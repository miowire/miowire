//! Multi-threaded WinDivert 2.2 packet shaping runtime (`proc-tree`, `flow-track`, `packet-rx`, `packet-tx`).

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use std::net::{IpAddr, Ipv4Addr};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering as AtomicOrd};
use std::sync::{Arc, Mutex, RwLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::packet::{DomainIpCache, FlowKey, parse_ip_packet};
use crate::policy::{
    EnginePolicySnapshot, EngineRuntimeStatus, EngineTrafficSnapshot, FlowTrafficRate,
    PidTrafficRate,
};
use crate::shaper::{
    CompiledPolicy, PacketVerdict, ProcessMeta, ShaperMutableState, current_unix_ms,
    evaluate_packet,
};
use crate::windivert_ffi::{
    WINDIVERT_EVENT_FLOW_DELETED, WINDIVERT_EVENT_FLOW_ESTABLISHED, WINDIVERT_FLAG_RECV_ONLY,
    WINDIVERT_FLAG_SNIFF, WINDIVERT_LAYER_FLOW, WINDIVERT_LAYER_NETWORK, WINDIVERT_MTU_MAX,
    WINDIVERT_PARAM_QUEUE_LENGTH, WINDIVERT_PARAM_QUEUE_SIZE, WINDIVERT_PARAM_QUEUE_TIME,
    WinDivertAddress, flow_addr_to_ip, inspect_driver_files,
};

const PROC_EXIT_TTL: Duration = Duration::from_secs(10);
const FLOW_IDLE_TTL: Duration = Duration::from_secs(15);
const MAX_LEDGER_FLOWS: usize = 4096;

#[derive(Default)]
pub struct TrafficLedger {
    pid_totals: HashMap<u32, (u64, u64)>,
    flow_totals: HashMap<FlowKey, (u32, u64, u64, Instant)>,
    prev_sample: Option<(Instant, HashMap<u32, (u64, u64)>, HashMap<FlowKey, (u64, u64)>)>,
}

impl TrafficLedger {
    pub fn clear(&mut self) {
        self.pid_totals.clear();
        self.flow_totals.clear();
        self.prev_sample = None;
    }

    pub fn record(&mut self, pid: u32, fk: FlowKey, bytes: u64, outbound: bool, now: Instant) {
        if bytes == 0 {
            return;
        }
        let pe = self.pid_totals.entry(pid).or_insert((0, 0));
        if outbound {
            pe.1 = pe.1.saturating_add(bytes);
        } else {
            pe.0 = pe.0.saturating_add(bytes);
        }

        if !self.flow_totals.contains_key(&fk) && self.flow_totals.len() >= MAX_LEDGER_FLOWS {
            self.flow_totals
                .retain(|_, (_, _, _, seen)| now.saturating_duration_since(*seen) <= FLOW_IDLE_TTL);
            if self.flow_totals.len() >= MAX_LEDGER_FLOWS {
                if let Some(oldest_k) = self
                    .flow_totals
                    .iter()
                    .min_by_key(|(_, (_, _, _, seen))| *seen)
                    .map(|(k, _)| *k)
                {
                    self.flow_totals.remove(&oldest_k);
                }
            }
        }

        let fe = self.flow_totals.entry(fk).or_insert((pid, 0, 0, now));
        fe.0 = pid;
        if outbound {
            fe.2 = fe.2.saturating_add(bytes);
        } else {
            fe.1 = fe.1.saturating_add(bytes);
        }
        fe.3 = now;
    }

    pub fn snapshot_rates(
        &mut self,
        dns_cache: &RwLock<DomainIpCache>,
        now: Instant,
    ) -> EngineTrafficSnapshot {
        self.flow_totals
            .retain(|_, (_, _, _, seen)| now.saturating_duration_since(*seen) <= FLOW_IDLE_TTL);

        let dt = self
            .prev_sample
            .as_ref()
            .map(|(prev_t, _, _)| now.saturating_duration_since(*prev_t).as_secs_f64())
            .unwrap_or(0.0);

        let mut pids = Vec::with_capacity(self.pid_totals.len());
        let mut next_pid_prev = HashMap::with_capacity(self.pid_totals.len());

        for (&pid, &(down_tot, up_tot)) in &self.pid_totals {
            next_pid_prev.insert(pid, (down_tot, up_tot));
            let (down_bps, up_bps) = if dt >= 0.05 {
                let (pd, pu) = self
                    .prev_sample
                    .as_ref()
                    .and_then(|(_, pm, _)| pm.get(&pid).copied())
                    .unwrap_or((down_tot, up_tot));
                (
                    down_tot.saturating_sub(pd) as f64 / dt,
                    up_tot.saturating_sub(pu) as f64 / dt,
                )
            } else {
                (0.0, 0.0)
            };
            if down_bps > 0.0 || up_bps > 0.0 || down_tot > 0 || up_tot > 0 {
                pids.push(PidTrafficRate {
                    pid,
                    down_bps,
                    up_bps,
                    total_down_bytes: down_tot,
                    total_up_bytes: up_tot,
                });
            }
        }

        let mut flows = Vec::with_capacity(self.flow_totals.len());
        let mut next_flow_prev = HashMap::with_capacity(self.flow_totals.len());
        let dns_guard = dns_cache.read().ok();

        for (fk, &(pid, down_tot, up_tot, _)) in &self.flow_totals {
            next_flow_prev.insert(*fk, (down_tot, up_tot));
            let (down_bps, up_bps) = if dt >= 0.05 {
                let (pd, pu) = self
                    .prev_sample
                    .as_ref()
                    .and_then(|(_, _, fm)| fm.get(fk).copied())
                    .unwrap_or((down_tot, up_tot));
                (
                    down_tot.saturating_sub(pd) as f64 / dt,
                    up_tot.saturating_sub(pu) as f64 / dt,
                )
            } else {
                (0.0, 0.0)
            };
            let proto = match fk.proto {
                6 => "TCP",
                17 => "UDP",
                1 | 58 => "ICMP",
                _ => "OTHER",
            }
            .to_owned();
            let remote_domain = dns_guard
                .as_ref()
                .and_then(|d| d.lookup(fk.remote_ip, now).map(ToOwned::to_owned));
            flows.push(FlowTrafficRate {
                pid,
                proto,
                local_addr: fk.local_ip.to_string(),
                local_port: fk.local_port,
                remote_addr: fk.remote_ip.to_string(),
                remote_port: fk.remote_port,
                remote_domain,
                down_bps,
                up_bps,
                total_down_bytes: down_tot,
                total_up_bytes: up_tot,
            });
        }
        drop(dns_guard);

        self.prev_sample = Some((now, next_pid_prev, next_flow_prev));
        EngineTrafficSnapshot { pids, flows }
    }
}

#[derive(Default)]
pub struct RuntimeCounters {
    pub packets_passed: AtomicU64,
    pub packets_shaped: AtomicU64,
    pub packets_delayed: AtomicU64,
    pub packets_dropped: AtomicU64,
    pub packets_blocked: AtomicU64,
    pub queued_bytes: AtomicU64,
}

#[derive(Default)]
pub struct ProcessTable {
    entries: HashMap<u32, (ProcessMeta, Option<Instant>)>,
}

impl ProcessTable {
    pub fn update_snapshot(&mut self, live: Vec<(u32, u32, String, String)>, now: Instant) {
        let mut by_pid: HashMap<u32, (u32, String, String)> =
            HashMap::with_capacity(live.len());
        for (pid, ppid, name, exe_path) in &live {
            by_pid.insert(*pid, (*ppid, name.clone(), exe_path.clone()));
        }

        for &(pid, ppid, ref name, ref exe_path) in &live {
            let mut ancestors = Vec::with_capacity(6);
            ancestors.push(name.to_ascii_lowercase());
            let mut cur_ppid = ppid;
            let mut parent_name = None;
            for step in 0..8 {
                if cur_ppid <= 4 {
                    break;
                }
                if let Some((next_ppid, pname, _)) = by_pid.get(&cur_ppid) {
                    if step == 0 && !pname.eq_ignore_ascii_case(name) {
                        parent_name = Some(pname.clone());
                    }
                    let low = pname.to_ascii_lowercase();
                    if !ancestors.contains(&low) {
                        ancestors.push(low);
                    }
                    if *next_ppid == cur_ppid {
                        break;
                    }
                    cur_ppid = *next_ppid;
                } else {
                    break;
                }
            }
            let meta = ProcessMeta {
                pid,
                parent_pid: ppid,
                name: name.clone(),
                name_lower: name.to_ascii_lowercase(),
                exe_path: exe_path.clone(),
                exe_path_lower: exe_path.replace('\\', "/").to_ascii_lowercase(),
                parent_name,
                ancestors_lower: ancestors,
            };
            self.entries.insert(pid, (meta, None));
        }

        // Mark missing processes with exit TTL, purge expired entries
        self.entries.retain(|pid, (_, exited_at)| {
            if by_pid.contains_key(pid) {
                true
            } else {
                let exp = exited_at.get_or_insert(now + PROC_EXIT_TTL);
                *exp > now
            }
        });
    }

    pub fn get(&self, pid: u32) -> Option<ProcessMeta> {
        self.entries.get(&pid).map(|(m, _)| m.clone())
    }

    /// Inserts or refreshes a single newly-observed PID immediately on cache miss.
    pub fn insert_single(&mut self, pid: u32, name: String, exe_path: String) -> ProcessMeta {
        let name_lower = name.to_ascii_lowercase();
        let meta = ProcessMeta {
            pid,
            parent_pid: 0,
            name,
            name_lower: name_lower.clone(),
            exe_path: exe_path.clone(),
            exe_path_lower: exe_path.replace('\\', "/").to_ascii_lowercase(),
            parent_name: None,
            ancestors_lower: vec![name_lower],
        };
        self.entries.insert(pid, (meta.clone(), None));
        meta
    }
}

#[derive(Default)]
pub struct FlowTable {
    map: HashMap<FlowKey, u32>,
    port_fallback: HashMap<(u8, u16), u32>,
}

impl FlowTable {
    pub fn insert(&mut self, key: FlowKey, pid: u32) {
        if self.map.len() > 32_768 {
            self.map.clear();
        }
        if self.port_fallback.len() > 32_768 {
            self.port_fallback.clear();
        }
        self.map.insert(key, pid);
        if key.local_port > 0 {
            self.port_fallback.insert((key.proto, key.local_port), pid);
        }
    }

    pub fn remove(&mut self, key: &FlowKey) {
        self.map.remove(key);
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn lookup(&self, key: &FlowKey) -> Option<u32> {
        self.map
            .get(key)
            .copied()
            .or_else(|| self.port_fallback.get(&(key.proto, key.local_port)).copied())
    }
}

struct ScheduledPacket {
    release_at: Instant,
    seq: u64,
    data: Vec<u8>,
    addr: WinDivertAddress,
}

impl PartialEq for ScheduledPacket {
    fn eq(&self, other: &Self) -> bool {
        self.release_at == other.release_at && self.seq == other.seq
    }
}

impl Eq for ScheduledPacket {}

impl PartialOrd for ScheduledPacket {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for ScheduledPacket {
    fn cmp(&self, other: &Self) -> Ordering {
        // Reverse order for min-heap via BinaryHeap
        other
            .release_at
            .cmp(&self.release_at)
            .then_with(|| other.seq.cmp(&self.seq))
    }
}

#[cfg(windows)]
struct TxWakeHandle(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
unsafe impl Send for TxWakeHandle {}
#[cfg(windows)]
unsafe impl Sync for TxWakeHandle {}
#[cfg(windows)]
impl Drop for TxWakeHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(self.0);
            }
        }
    }
}

#[cfg(windows)]
struct DelayQueue {
    heap: Mutex<BinaryHeap<ScheduledPacket>>,
    wake_event: TxWakeHandle,
}

#[cfg(windows)]
impl DelayQueue {
    fn new() -> Result<Self, String> {
        use windows_sys::Win32::System::Threading::CreateEventW;
        let ev = unsafe { CreateEventW(std::ptr::null(), 0, 0, std::ptr::null()) };
        if ev.is_null() {
            return Err("Failed creating TX wake event".to_owned());
        }
        Ok(Self {
            heap: Mutex::new(BinaryHeap::with_capacity(256)),
            wake_event: TxWakeHandle(ev),
        })
    }

    fn signal(&self) {
        unsafe {
            windows_sys::Win32::System::Threading::SetEvent(self.wake_event.0);
        }
    }

    fn push(&self, pkt: ScheduledPacket, counters: &RuntimeCounters, max_queue_bytes: u64) -> bool {
        let sz = pkt.data.len() as u64;
        let cur = counters.queued_bytes.load(AtomicOrd::Relaxed);
        if cur + sz > max_queue_bytes {
            counters.packets_dropped.fetch_add(1, AtomicOrd::Relaxed);
            return false;
        }
        counters.queued_bytes.fetch_add(sz, AtomicOrd::Relaxed);
        let wake_now = {
            let mut h = match self.heap.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            let prev_top = h.peek().map(|x| x.release_at);
            let rel = pkt.release_at;
            h.push(pkt);
            prev_top.map(|t| rel < t).unwrap_or(true)
        };
        if wake_now {
            self.signal();
        }
        true
    }
}

pub struct ShaperRuntime {
    stop_flag: Arc<AtomicBool>,
    active_flag: Arc<AtomicBool>,
    policy: Arc<RwLock<Arc<CompiledPolicy>>>,
    shaper_state: Arc<Mutex<ShaperMutableState>>,
    proc_table: Arc<RwLock<ProcessTable>>,
    flow_table: Arc<RwLock<FlowTable>>,
    dns_cache: Arc<RwLock<DomainIpCache>>,
    traffic_ledger: Arc<Mutex<TrafficLedger>>,
    exempt_loopback_ports: Arc<RwLock<Vec<u16>>>,
    counters: Arc<RuntimeCounters>,
    last_error: Arc<Mutex<Option<String>>>,
    #[cfg(windows)]
    net_handle: Arc<Mutex<Option<Arc<crate::windivert_ffi::api::WinDivertHandle>>>>,
    #[cfg(windows)]
    flow_handle: Arc<Mutex<Option<Arc<crate::windivert_ffi::api::WinDivertHandle>>>>,
    #[cfg(windows)]
    delay_queue: Arc<Mutex<Option<Arc<DelayQueue>>>>,
    threads: Mutex<Vec<JoinHandle<()>>>,
    rule_count: AtomicU32,
    app_count: AtomicU32,
}

impl Default for ShaperRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl ShaperRuntime {
    pub fn new() -> Self {
        let initial = Arc::new(CompiledPolicy::compile(&EnginePolicySnapshot::default()));
        Self {
            stop_flag: Arc::new(AtomicBool::new(false)),
            active_flag: Arc::new(AtomicBool::new(false)),
            policy: Arc::new(RwLock::new(initial)),
            shaper_state: Arc::new(Mutex::new(ShaperMutableState::default())),
            proc_table: Arc::new(RwLock::new(ProcessTable::default())),
            flow_table: Arc::new(RwLock::new(FlowTable::default())),
            dns_cache: Arc::new(RwLock::new(DomainIpCache::default())),
            traffic_ledger: Arc::new(Mutex::new(TrafficLedger::default())),
            exempt_loopback_ports: Arc::new(RwLock::new(Vec::new())),
            counters: Arc::new(RuntimeCounters::default()),
            last_error: Arc::new(Mutex::new(None)),
            #[cfg(windows)]
            net_handle: Arc::new(Mutex::new(None)),
            #[cfg(windows)]
            flow_handle: Arc::new(Mutex::new(None)),
            #[cfg(windows)]
            delay_queue: Arc::new(Mutex::new(None)),
            threads: Mutex::new(Vec::new()),
            rule_count: AtomicU32::new(0),
            app_count: AtomicU32::new(0),
        }
    }

    /// Registers a loopback TCP port (such as the elevated Daemon control port)
    /// that must never be shaped or delayed even when localhost shaping is active.
    pub fn add_exempt_loopback_port(&self, port: u16) {
        if port == 0 {
            return;
        }
        if let Ok(mut ports) = self.exempt_loopback_ports.write() {
            if !ports.contains(&port) {
                ports.push(port);
            }
        }
    }

    pub fn update_policy(&self, snapshot: &EnginePolicySnapshot) {
        let compiled = Arc::new(CompiledPolicy::compile(snapshot));
        self.rule_count
            .store(compiled.rules.len() as u32, AtomicOrd::Relaxed);
        self.app_count
            .store(compiled.apps.len() as u32, AtomicOrd::Relaxed);
        if let Ok(mut w) = self.policy.write() {
            *w = compiled;
        }
    }

    pub fn is_active(&self) -> bool {
        self.active_flag.load(AtomicOrd::Relaxed)
    }

    pub fn snapshot_traffic_rates(&self) -> EngineTrafficSnapshot {
        let mut g = match self.traffic_ledger.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        g.snapshot_rates(&self.dns_cache, Instant::now())
    }

    pub fn status(&self, mode: &str, is_elevated: bool, helper_registered: bool, daemon_available: bool, daemon_pid: Option<u32>) -> EngineRuntimeStatus {
        let insp = inspect_driver_files();
        let flow_entries = self
            .flow_table
            .read()
            .map(|f| f.len() as u32)
            .unwrap_or(0);
        let dns_cache_entries = self
            .dns_cache
            .read()
            .map(|d| d.len() as u32)
            .unwrap_or(0);
        let err = self.last_error.lock().ok().and_then(|g| g.clone());

        EngineRuntimeStatus {
            active: self.is_active(),
            mode: mode.to_owned(),
            is_elevated,
            helper_registered,
            daemon_available,
            daemon_pid,
            driver_files_present: insp.files_present,
            driver_signature_valid: insp.signature_valid,
            driver_dir: insp.dir,
            driver_version: insp.version,
            packets_passed: self.counters.packets_passed.load(AtomicOrd::Relaxed),
            packets_shaped: self.counters.packets_shaped.load(AtomicOrd::Relaxed),
            packets_delayed: self.counters.packets_delayed.load(AtomicOrd::Relaxed),
            packets_dropped: self.counters.packets_dropped.load(AtomicOrd::Relaxed),
            packets_blocked: self.counters.packets_blocked.load(AtomicOrd::Relaxed),
            queued_bytes: self.counters.queued_bytes.load(AtomicOrd::Relaxed),
            flow_entries,
            dns_cache_entries,
            active_rules: self.rule_count.load(AtomicOrd::Relaxed),
            active_apps: self.app_count.load(AtomicOrd::Relaxed),
            last_error: err,
        }
    }

    #[cfg(not(windows))]
    pub fn start(&self) -> Result<(), String> {
        Err("WinDivert runtime is only supported on Windows".to_owned())
    }

    #[cfg(windows)]
    pub fn start(&self) -> Result<(), String> {
        use crate::windivert_ffi::api::WinDivertLib;

        if self.active_flag.load(AtomicOrd::Relaxed) {
            return Ok(());
        }

        if let Ok(mut e) = self.last_error.lock() {
            *e = None;
        }

        let lib = match WinDivertLib::load() {
            Ok(l) => l,
            Err(err) => {
                if let Ok(mut e) = self.last_error.lock() {
                    *e = Some(err.clone());
                }
                return Err(err);
            }
        };

        let net_h = match lib.open("ip or ipv6", WINDIVERT_LAYER_NETWORK, 100, 0) {
            Ok(h) => Arc::new(h),
            Err(err) => {
                if let Ok(mut e) = self.last_error.lock() {
                    *e = Some(err.clone());
                }
                return Err(err);
            }
        };
        let _ = net_h.set_param(WINDIVERT_PARAM_QUEUE_LENGTH, 8192);
        let _ = net_h.set_param(WINDIVERT_PARAM_QUEUE_TIME, 4000);
        let _ = net_h.set_param(WINDIVERT_PARAM_QUEUE_SIZE, 16 * 1024 * 1024);

        let flow_h = match lib.open(
            "true",
            WINDIVERT_LAYER_FLOW,
            0,
            WINDIVERT_FLAG_SNIFF | WINDIVERT_FLAG_RECV_ONLY,
        ) {
            Ok(h) => Some(Arc::new(h)),
            Err(_) => None, // Fall back cleanly to IpHelper socket table seeding if FLOW unavailable
        };

        let delay_q = match DelayQueue::new() {
            Ok(q) => Arc::new(q),
            Err(err) => {
                drop(flow_h);
                drop(net_h);
                return Err(err);
            }
        };

        // Initial synchronous process & socket table seed before packets flow
        seed_process_table(&self.proc_table);
        seed_iphelper_flows(&self.flow_table);

        self.stop_flag.store(false, AtomicOrd::SeqCst);
        *self.net_handle.lock().unwrap() = Some(net_h.clone());
        *self.flow_handle.lock().unwrap() = flow_h.clone();
        *self.delay_queue.lock().unwrap() = Some(delay_q.clone());
        self.active_flag.store(true, AtomicOrd::SeqCst);

        let mut handles = Vec::new();
        let self_pid = unsafe { windows_sys::Win32::System::Threading::GetCurrentProcessId() };

        // 1. Process tree refresh thread
        {
            let stop = self.stop_flag.clone();
            let procs = self.proc_table.clone();
            if let Ok(jh) = std::thread::Builder::new()
                .name("miowire-proc-tree".to_owned())
                .spawn(move || {
                    while !stop.load(AtomicOrd::Relaxed) {
                        std::thread::sleep(Duration::from_millis(750));
                        if stop.load(AtomicOrd::Relaxed) {
                            break;
                        }
                        seed_process_table(&procs);
                    }
                })
            {
                handles.push(jh);
            }
        }

        // 2. WinDivert FLOW 5-tuple -> PID tracker thread
        if let Some(fh) = flow_h {
            let stop = self.stop_flag.clone();
            let flows = self.flow_table.clone();
            if let Ok(jh) = std::thread::Builder::new()
                .name("miowire-flow-track".to_owned())
                .spawn(move || {
                    let mut addr = WinDivertAddress::default();
                    let mut dummy = [0u8; 64];
                    while !stop.load(AtomicOrd::Relaxed) {
                        match fh.recv(&mut dummy, &mut addr) {
                            Ok(_) => {
                                let flow = unsafe { addr.data.flow };
                                let ev = addr.event();
                                let is_v6 = addr.ipv6();
                                let key = FlowKey {
                                    proto: flow.protocol,
                                    local_ip: flow_addr_to_ip(flow.local_addr, is_v6),
                                    local_port: u16::from_be(flow.local_port),
                                    remote_ip: flow_addr_to_ip(flow.remote_addr, is_v6),
                                    remote_port: u16::from_be(flow.remote_port),
                                };
                                if let Ok(mut w) = flows.write() {
                                    if ev == WINDIVERT_EVENT_FLOW_DELETED {
                                        w.remove(&key);
                                    } else if ev == WINDIVERT_EVENT_FLOW_ESTABLISHED {
                                        w.insert(key, flow.process_id);
                                    }
                                }
                            }
                            Err(_) => {
                                if stop.load(AtomicOrd::Relaxed) {
                                    break;
                                }
                                std::thread::sleep(Duration::from_millis(5));
                            }
                        }
                    }
                })
            {
                handles.push(jh);
            }
        }

        // 3. High-resolution TX delay scheduler thread
        {
            let stop = self.stop_flag.clone();
            let net_tx = net_h.clone();
            let q = delay_q.clone();
            let counters = self.counters.clone();
            if let Ok(jh) = std::thread::Builder::new()
                .name("miowire-packet-tx".to_owned())
                .spawn(move || {
                    run_tx_scheduler(stop, net_tx, q, counters);
                })
            {
                handles.push(jh);
            }
        }

        // 4. Packet RX, DNS snoop, policy evaluation & dispatch thread
        {
            let stop = self.stop_flag.clone();
            let net_rx = net_h;
            let q = delay_q;
            let policy_rw = self.policy.clone();
            let shaper_st = self.shaper_state.clone();
            let procs = self.proc_table.clone();
            let flows = self.flow_table.clone();
            let dns_cache = self.dns_cache.clone();
            let ledger = self.traffic_ledger.clone();
            let exempt_ports = self.exempt_loopback_ports.clone();
            let counters = self.counters.clone();
            if let Ok(jh) = std::thread::Builder::new()
                .name("miowire-packet-rx".to_owned())
                .spawn(move || {
                    run_packet_rx_loop(
                        self_pid,
                        stop,
                        net_rx,
                        q,
                        policy_rw,
                        shaper_st,
                        procs,
                        flows,
                        dns_cache,
                        ledger,
                        exempt_ports,
                        counters,
                    );
                })
            {
                handles.push(jh);
            }
        }

        *self.threads.lock().unwrap() = handles;
        Ok(())
    }

    pub fn stop(&self) {
        self.stop_flag.store(true, AtomicOrd::SeqCst);
        self.active_flag.store(false, AtomicOrd::SeqCst);

        #[cfg(windows)]
        {
            if let Some(h) = self.net_handle.lock().unwrap().as_ref() {
                h.shutdown();
            }
            if let Some(h) = self.flow_handle.lock().unwrap().as_ref() {
                h.shutdown();
            }
            if let Some(q) = self.delay_queue.lock().unwrap().as_ref() {
                q.signal();
            }
        }

        let joined: Vec<JoinHandle<()>> = self.threads.lock().unwrap().drain(..).collect();
        for jh in joined {
            let _ = jh.join();
        }

        #[cfg(windows)]
        {
            // Flush any queued packets immediately back into network stack before closing WinDivert handle
            if let (Some(q), Some(net_h)) = (
                self.delay_queue.lock().unwrap().take(),
                self.net_handle.lock().unwrap().take(),
            ) {
                if let Ok(mut heap) = q.heap.lock() {
                    while let Some(pkt) = heap.pop() {
                        let _ = net_h.send(&pkt.data, &pkt.addr);
                    }
                }
                self.counters.queued_bytes.store(0, AtomicOrd::Relaxed);
                drop(net_h);
            } else {
                *self.delay_queue.lock().unwrap() = None;
                *self.net_handle.lock().unwrap() = None;
            }
            *self.flow_handle.lock().unwrap() = None;
        }
        if let Ok(mut g) = self.traffic_ledger.lock() {
            g.clear();
        }
    }
}

impl Drop for ShaperRuntime {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(windows)]
fn run_tx_scheduler(
    stop: Arc<AtomicBool>,
    net_tx: Arc<crate::windivert_ffi::api::WinDivertHandle>,
    q: Arc<DelayQueue>,
    counters: Arc<RuntimeCounters>,
) {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{
        CreateWaitableTimerExW, SetWaitableTimer, WaitForMultipleObjects,
    };

    const CREATE_WAITABLE_TIMER_HIGH_RESOLUTION: u32 = 0x0000_0002;
    const TIMER_ALL_ACCESS: u32 = 0x001F_0003;

    let timer = unsafe {
        CreateWaitableTimerExW(
            std::ptr::null(),
            std::ptr::null(),
            CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,
            TIMER_ALL_ACCESS,
        )
    };
    let mut seq_wait_fallback = timer.is_null();

    while !stop.load(AtomicOrd::Relaxed) {
        let now = Instant::now();
        let mut next_deadline: Option<Instant> = None;

        {
            let mut heap = match q.heap.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            while let Some(top) = heap.peek() {
                if top.release_at <= now + Duration::from_micros(250) {
                    let pkt = heap.pop().unwrap();
                    counters
                        .queued_bytes
                        .fetch_sub(pkt.data.len() as u64, AtomicOrd::Relaxed);
                    let _ = net_tx.send(&pkt.data, &pkt.addr);
                } else {
                    next_deadline = Some(top.release_at);
                    break;
                }
            }
        }

        if stop.load(AtomicOrd::Relaxed) {
            break;
        }

        if let Some(deadline) = next_deadline {
            let wait_dur = deadline.saturating_duration_since(Instant::now());
            if !seq_wait_fallback {
                // Relative negative 100ns intervals for SetWaitableTimer
                let hundreds_ns = -((wait_dur.as_nanos() / 100).max(1) as i64);
                let ok = unsafe {
                    SetWaitableTimer(timer, &hundreds_ns, 0, None, std::ptr::null(), 0) != 0
                };
                if ok {
                    let handles = [timer, q.wake_event.0];
                    let _ = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, 250) };
                } else {
                    seq_wait_fallback = true;
                }
            }
            if seq_wait_fallback {
                let handles = [q.wake_event.0];
                let ms = wait_dur.as_millis().clamp(1, 50) as u32;
                let _ = unsafe { WaitForMultipleObjects(1, handles.as_ptr(), 0, ms) };
            }
        } else {
            let handles = [q.wake_event.0];
            let rc = unsafe { WaitForMultipleObjects(1, handles.as_ptr(), 0, 250) };
            let _ = rc == WAIT_OBJECT_0;
        }
    }

    if !timer.is_null() {
        unsafe { CloseHandle(timer) };
    }
}

fn is_miowire_process(meta: Option<&ProcessMeta>) -> bool {
    matches!(
        meta.map(|m| m.name_lower.as_str()),
        Some("miowire.exe" | "miowire-daemon.exe")
    )
}

fn is_exempt_loopback_port(ports: &RwLock<Vec<u16>>, src_port: u16, dst_port: u16) -> bool {
    if (47320..=47329).contains(&src_port) || (47320..=47329).contains(&dst_port) {
        return true;
    }
    ports
        .read()
        .map(|list| list.contains(&src_port) || list.contains(&dst_port))
        .unwrap_or(false)
}

#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn run_packet_rx_loop(
    self_pid: u32,
    stop: Arc<AtomicBool>,
    net_rx: Arc<crate::windivert_ffi::api::WinDivertHandle>,
    delay_q: Arc<DelayQueue>,
    policy_rw: Arc<RwLock<Arc<CompiledPolicy>>>,
    shaper_st: Arc<Mutex<ShaperMutableState>>,
    procs: Arc<RwLock<ProcessTable>>,
    flows: Arc<RwLock<FlowTable>>,
    dns_cache: Arc<RwLock<DomainIpCache>>,
    traffic_ledger: Arc<Mutex<TrafficLedger>>,
    exempt_ports: Arc<RwLock<Vec<u16>>>,
    counters: Arc<RuntimeCounters>,
) {
    let mut buf = vec![0u8; WINDIVERT_MTU_MAX];
    let mut addr = WinDivertAddress::default();
    let mut seq = 0u64;
    let mut last_reseed = Instant::now();

    while !stop.load(AtomicOrd::Relaxed) {
        let len = match net_rx.recv(&mut buf, &mut addr) {
            Ok(n) => n,
            Err(_) => {
                if stop.load(AtomicOrd::Relaxed) {
                    break;
                }
                continue;
            }
        };

        let raw = &buf[..len];
        let now = Instant::now();
        let now_ms = current_unix_ms();

        let pol = match policy_rw.read() {
            Ok(g) => g.clone(),
            Err(p) => p.into_inner().clone(),
        };

        let is_loopback = addr.loopback();
        if is_loopback && pol.bypass_loopback {
            counters.packets_passed.fetch_add(1, AtomicOrd::Relaxed);
            let _ = net_rx.send(raw, &addr);
            continue;
        }

        let outbound = addr.outbound();
        let Some(mut parsed) = parse_ip_packet(raw, outbound) else {
            counters.packets_passed.fetch_add(1, AtomicOrd::Relaxed);
            let _ = net_rx.send(raw, &addr);
            continue;
        };
        if is_loopback {
            parsed.is_loopback = true;
        }

        // Unconditional protection for MioWire Daemon IPC and Local AI API ports
        if parsed.is_loopback && is_exempt_loopback_port(&exempt_ports, parsed.src_port, parsed.dst_port) {
            counters.packets_passed.fetch_add(1, AtomicOrd::Relaxed);
            let _ = net_rx.send(raw, &addr);
            continue;
        }

        // Passively snoop inbound DNS responses without hijacking or delaying DNS
        if !outbound && parsed.src_port == 53 && parsed.payload_offset < raw.len() {
            if let Ok(mut cache) = dns_cache.write() {
                cache.snoop_dns_response(&raw[parsed.payload_offset..], now);
            }
        }

        let fk = parsed.flow_key();
        let mut pid_opt = flows.read().ok().and_then(|f| f.lookup(&fk));
        let rev_fk = FlowKey {
            proto: fk.proto,
            local_ip: fk.remote_ip,
            local_port: fk.remote_port,
            remote_ip: fk.local_ip,
            remote_port: fk.local_port,
        };
        let mut peer_pid_opt = if parsed.is_loopback {
            flows.read().ok().and_then(|f| f.lookup(&rev_fk))
        } else {
            None
        };
        let reseed_backoff = if pol.has_shaping_rules(now_ms) {
            Duration::from_millis(15)
        } else {
            Duration::from_millis(250)
        };
        if (pid_opt.is_none() || (parsed.is_loopback && peer_pid_opt.is_none()))
            && now.duration_since(last_reseed) >= reseed_backoff
        {
            last_reseed = now;
            seed_iphelper_flows(&flows);
            if pid_opt.is_none() {
                pid_opt = flows.read().ok().and_then(|f| f.lookup(&fk));
            }
            if parsed.is_loopback && peer_pid_opt.is_none() {
                peer_pid_opt = flows.read().ok().and_then(|f| f.lookup(&rev_fk));
            }
        }

        let proc_meta = pid_opt.and_then(|pid| resolve_pid_on_demand(pid, &procs));
        let peer_proc_meta = peer_pid_opt.and_then(|pid| resolve_pid_on_demand(pid, &procs));

        // Mandatory self/MioWire exemption so GUI <-> Daemon or AI API loopback is never touched
        if pid_opt == Some(self_pid)
            || peer_pid_opt == Some(self_pid)
            || is_miowire_process(proc_meta.as_ref())
            || is_miowire_process(peer_proc_meta.as_ref())
        {
            counters.packets_passed.fetch_add(1, AtomicOrd::Relaxed);
            let _ = net_rx.send(raw, &addr);
            continue;
        }

        // Accumulate live per-PID & per-5-tuple telemetry regardless of whether shaping rules apply
        if pid_opt.is_some() || peer_pid_opt.is_some() {
            if let Ok(mut ledger) = traffic_ledger.lock() {
                if let Some(pid) = pid_opt {
                    ledger.record(pid, fk, raw.len() as u64, outbound, now);
                }
                if let Some(peer_pid) = peer_pid_opt {
                    if Some(peer_pid) != pid_opt {
                        ledger.record(peer_pid, rev_fk, raw.len() as u64, !outbound, now);
                    }
                }
            }
        }

        // Fast bypass if engine stopped / global bypass / no active rules or QUIC UDP:443 enforcement
        if !pol.has_active_enforcement(now_ms) {
            counters.packets_passed.fetch_add(1, AtomicOrd::Relaxed);
            let _ = net_rx.send(raw, &addr);
            continue;
        }

        let domain_opt = dns_cache
            .read()
            .ok()
            .and_then(|c| c.lookup(parsed.remote_ip, now).map(ToOwned::to_owned));

        let verdict = {
            let mut st = match shaper_st.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            let primary = evaluate_packet(
                &pol,
                &mut st,
                &parsed,
                proc_meta.as_ref(),
                domain_opt.as_deref(),
                now,
                now_ms,
            );
            if parsed.is_loopback
                && matches!(primary, PacketVerdict::Bypass)
                && peer_proc_meta.is_some()
            {
                let peer_pkt = parsed.reversed_for_peer();
                evaluate_packet(
                    &pol,
                    &mut st,
                    &peer_pkt,
                    peer_proc_meta.as_ref(),
                    domain_opt.as_deref(),
                    now,
                    now_ms,
                )
            } else {
                primary
            }
        };

        match verdict {
            PacketVerdict::Bypass => {
                counters.packets_passed.fetch_add(1, AtomicOrd::Relaxed);
                let _ = net_rx.send(raw, &addr);
            }
            PacketVerdict::Block => {
                counters.packets_blocked.fetch_add(1, AtomicOrd::Relaxed);
            }
            PacketVerdict::Drop => {
                counters.packets_dropped.fetch_add(1, AtomicOrd::Relaxed);
            }
            PacketVerdict::Deliver {
                release_at,
                delayed,
                duplicate,
            } => {
                counters.packets_shaped.fetch_add(1, AtomicOrd::Relaxed);
                if duplicate {
                    let _ = net_rx.send(raw, &addr);
                }
                if !delayed {
                    let _ = net_rx.send(raw, &addr);
                } else {
                    counters.packets_delayed.fetch_add(1, AtomicOrd::Relaxed);
                    seq = seq.wrapping_add(1);
                    let item = ScheduledPacket {
                        release_at,
                        seq,
                        data: raw.to_vec(),
                        addr,
                    };
                    if !delay_q.push(item, &counters, pol.max_queue_bytes) {
                        // Queue full: already counted as dropped inside push()
                    }
                }
            }
        }
    }
}

#[cfg(windows)]
fn resolve_pid_on_demand(pid: u32, proc_table: &Arc<RwLock<ProcessTable>>) -> Option<ProcessMeta> {
    if let Some(hit) = proc_table.read().ok().and_then(|t| t.get(pid)) {
        return Some(hit);
    }
    if pid <= 4 {
        return None;
    }

    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };

    let exe_path = unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let mut sz = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut sz) != 0 && sz > 0;
        CloseHandle(h);
        if !ok {
            return None;
        }
        String::from_utf16_lossy(&buf[..sz as usize])
    };
    let name = std::path::Path::new(&exe_path)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(&exe_path)
        .to_owned();

    if let Ok(mut w) = proc_table.write() {
        Some(w.insert_single(pid, name, exe_path))
    } else {
        None
    }
}

#[cfg(windows)]
fn seed_process_table(proc_table: &Arc<RwLock<ProcessTable>>) {
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };

    static PATH_CACHE: Mutex<Option<HashMap<(u32, String), String>>> = Mutex::new(None);
    let mut cache = PATH_CACHE
        .lock()
        .unwrap()
        .take()
        .unwrap_or_default();

    let mut live = Vec::with_capacity(256);
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == -1isize as *mut core::ffi::c_void || snap.is_null() {
            *PATH_CACHE.lock().unwrap() = Some(cache);
            return;
        }
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let pid = entry.th32ProcessID;
                let ppid = entry.th32ParentProcessID;
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if pid > 4 && !name.is_empty() {
                    let key = (pid, name.to_ascii_lowercase());
                    let exe_path = if let Some(hit) = cache.get(&key) {
                        hit.clone()
                    } else {
                        let mut resolved = None;
                        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                        if !h.is_null() {
                            let mut buf = [0u16; 1024];
                            let mut sz = buf.len() as u32;
                            if QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut sz) != 0
                                && sz > 0
                            {
                                resolved = Some(String::from_utf16_lossy(&buf[..sz as usize]));
                            }
                            CloseHandle(h);
                        }
                        let path = resolved.unwrap_or_else(|| name.clone());
                        cache.insert(key, path.clone());
                        path
                    };
                    live.push((pid, ppid, name, exe_path));
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }

    if cache.len() > 2048 {
        cache.clear();
    }
    *PATH_CACHE.lock().unwrap() = Some(cache);

    if let Ok(mut w) = proc_table.write() {
        w.update_snapshot(live, Instant::now());
    }
}

#[cfg(windows)]
fn seed_iphelper_flows(flow_table: &Arc<RwLock<FlowTable>>) {
    use std::net::Ipv6Addr;
    use windows_sys::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, GetExtendedUdpTable, MIB_TCP6TABLE_OWNER_PID, MIB_TCPTABLE_OWNER_PID,
        MIB_UDP6TABLE_OWNER_PID, MIB_UDPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_ALL,
        UDP_TABLE_OWNER_PID,
    };
    use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};

    let mut items: Vec<(FlowKey, u32)> = Vec::with_capacity(256);

    unsafe {
        // TCPv4 active table
        let mut sz = 0u32;
        let r1 = GetExtendedTcpTable(
            std::ptr::null_mut(),
            &mut sz,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_ALL,
            0,
        );
        if (r1 == ERROR_INSUFFICIENT_BUFFER || r1 == NO_ERROR) && sz > 0 {
            let mut buf = vec![0u8; sz as usize];
            if GetExtendedTcpTable(
                buf.as_mut_ptr().cast(),
                &mut sz,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            ) == NO_ERROR
            {
                let tbl = &*(buf.as_ptr() as *const MIB_TCPTABLE_OWNER_PID);
                let rows = std::slice::from_raw_parts(tbl.table.as_ptr(), tbl.dwNumEntries as usize);
                for row in rows {
                    if row.dwRemoteAddr == 0 {
                        continue;
                    }
                    let [la, lb, lc, ld] = row.dwLocalAddr.to_le_bytes();
                    let [ra, rb, rc, rd] = row.dwRemoteAddr.to_le_bytes();
                    items.push((
                        FlowKey {
                            proto: 6,
                            local_ip: IpAddr::V4(Ipv4Addr::new(la, lb, lc, ld)),
                            local_port: u16::from_be(row.dwLocalPort as u16),
                            remote_ip: IpAddr::V4(Ipv4Addr::new(ra, rb, rc, rd)),
                            remote_port: u16::from_be(row.dwRemotePort as u16),
                        },
                        row.dwOwningPid,
                    ));
                }
            }
        }

        // TCPv6 active table
        let mut sz6 = 0u32;
        let r6 = GetExtendedTcpTable(
            std::ptr::null_mut(),
            &mut sz6,
            0,
            AF_INET6 as u32,
            TCP_TABLE_OWNER_PID_ALL,
            0,
        );
        if (r6 == ERROR_INSUFFICIENT_BUFFER || r6 == NO_ERROR) && sz6 > 0 {
            let mut buf = vec![0u8; sz6 as usize];
            if GetExtendedTcpTable(
                buf.as_mut_ptr().cast(),
                &mut sz6,
                0,
                AF_INET6 as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            ) == NO_ERROR
            {
                let tbl = &*(buf.as_ptr() as *const MIB_TCP6TABLE_OWNER_PID);
                let rows = std::slice::from_raw_parts(tbl.table.as_ptr(), tbl.dwNumEntries as usize);
                for row in rows {
                    if row.ucRemoteAddr == [0u8; 16] {
                        continue;
                    }
                    items.push((
                        FlowKey {
                            proto: 6,
                            local_ip: IpAddr::V6(Ipv6Addr::from(row.ucLocalAddr)),
                            local_port: u16::from_be(row.dwLocalPort as u16),
                            remote_ip: IpAddr::V6(Ipv6Addr::from(row.ucRemoteAddr)),
                            remote_port: u16::from_be(row.dwRemotePort as u16),
                        },
                        row.dwOwningPid,
                    ));
                }
            }
        }

        // UDPv4 bound sockets (wildcard remote 0.0.0.0:0 -> stored in port_fallback!)
        let mut usz = 0u32;
        let u1 = GetExtendedUdpTable(
            std::ptr::null_mut(),
            &mut usz,
            0,
            AF_INET as u32,
            UDP_TABLE_OWNER_PID,
            0,
        );
        if (u1 == ERROR_INSUFFICIENT_BUFFER || u1 == NO_ERROR) && usz > 0 {
            let mut buf = vec![0u8; usz as usize];
            if GetExtendedUdpTable(
                buf.as_mut_ptr().cast(),
                &mut usz,
                0,
                AF_INET as u32,
                UDP_TABLE_OWNER_PID,
                0,
            ) == NO_ERROR
            {
                let tbl = &*(buf.as_ptr() as *const MIB_UDPTABLE_OWNER_PID);
                let rows = std::slice::from_raw_parts(tbl.table.as_ptr(), tbl.dwNumEntries as usize);
                for row in rows {
                    let [la, lb, lc, ld] = row.dwLocalAddr.to_le_bytes();
                    items.push((
                        FlowKey {
                            proto: 17,
                            local_ip: IpAddr::V4(Ipv4Addr::new(la, lb, lc, ld)),
                            local_port: u16::from_be(row.dwLocalPort as u16),
                            remote_ip: IpAddr::V4(Ipv4Addr::UNSPECIFIED),
                            remote_port: 0,
                        },
                        row.dwOwningPid,
                    ));
                }
            }
        }

        // UDPv6 bound sockets (QUIC/HTTP3 over IPv6 -> stored in port_fallback!)
        let mut usz6 = 0u32;
        let u6 = GetExtendedUdpTable(
            std::ptr::null_mut(),
            &mut usz6,
            0,
            AF_INET6 as u32,
            UDP_TABLE_OWNER_PID,
            0,
        );
        if (u6 == ERROR_INSUFFICIENT_BUFFER || u6 == NO_ERROR) && usz6 > 0 {
            let mut buf = vec![0u8; usz6 as usize];
            if GetExtendedUdpTable(
                buf.as_mut_ptr().cast(),
                &mut usz6,
                0,
                AF_INET6 as u32,
                UDP_TABLE_OWNER_PID,
                0,
            ) == NO_ERROR
            {
                let tbl = &*(buf.as_ptr() as *const MIB_UDP6TABLE_OWNER_PID);
                let rows = std::slice::from_raw_parts(tbl.table.as_ptr(), tbl.dwNumEntries as usize);
                for row in rows {
                    items.push((
                        FlowKey {
                            proto: 17,
                            local_ip: IpAddr::V6(Ipv6Addr::from(row.ucLocalAddr)),
                            local_port: u16::from_be(row.dwLocalPort as u16),
                            remote_ip: IpAddr::V6(Ipv6Addr::UNSPECIFIED),
                            remote_port: 0,
                        },
                        row.dwOwningPid,
                    ));
                }
            }
        }
    }

    if let Ok(mut w) = flow_table.write() {
        for (k, pid) in items {
            w.insert(k, pid);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn process_table_builds_ancestor_chain_and_retains_ttl_grace_period() {
        let mut tbl = ProcessTable::default();
        let t0 = Instant::now();
        tbl.update_snapshot(
            vec![
                (100, 1, "pwsh.exe".to_owned(), r"C:\pwsh.exe".to_owned()),
                (200, 100, "aria2c.exe".to_owned(), r"C:\aria2c.exe".to_owned()),
            ],
            t0,
        );
        let child = tbl.get(200).unwrap();
        assert_eq!(child.parent_name.as_deref(), Some("pwsh.exe"));
        assert_eq!(child.ancestors_lower, vec!["aria2c.exe", "pwsh.exe"]);

        // Exited PID stays alive within 10s grace period
        tbl.update_snapshot(vec![(100, 1, "pwsh.exe".to_owned(), r"C:\pwsh.exe".to_owned())], t0 + Duration::from_secs(2));
        assert!(tbl.get(200).is_some());

        // Expired after 10s TTL
        tbl.update_snapshot(vec![(100, 1, "pwsh.exe".to_owned(), r"C:\pwsh.exe".to_owned())], t0 + Duration::from_secs(13));
        assert!(tbl.get(200).is_none());
    }

    #[test]
    fn traffic_ledger_tracks_rates_domains_and_evicts_idle_flows() {
        let mut ledger = TrafficLedger::default();
        let dns = RwLock::new(DomainIpCache::default());
        let t0 = Instant::now();
        let fk = FlowKey {
            proto: 17,
            local_ip: IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10)),
            local_port: 55123,
            remote_ip: IpAddr::V4(Ipv4Addr::new(104, 16, 10, 1)),
            remote_port: 443,
        };

        ledger.record(4242, fk, 1_000_000, false, t0);
        let s1 = ledger.snapshot_rates(&dns, t0);
        assert_eq!(s1.pids.len(), 1);
        assert_eq!(s1.pids[0].down_bps, 0.0); // First sample sets delta baseline

        ledger.record(4242, fk, 2_000_000, false, t0 + Duration::from_secs(1));
        ledger.record(4242, fk, 500_000, true, t0 + Duration::from_secs(1));
        let s2 = ledger.snapshot_rates(&dns, t0 + Duration::from_secs(1));
        assert!((s2.pids[0].down_bps - 2_000_000.0).abs() < 10_000.0);
        assert!((s2.pids[0].up_bps - 500_000.0).abs() < 10_000.0);
        assert_eq!(s2.flows.len(), 1);
        assert_eq!(s2.flows[0].proto, "UDP");

        // Stale flow (>15s idle) is evicted cleanly
        let s3 = ledger.snapshot_rates(&dns, t0 + Duration::from_secs(20));
        assert!(s3.flows.is_empty());
    }

    #[test]
    fn process_table_insert_single_populates_lowercase_lookup_immediately() {
        let mut tbl = ProcessTable::default();
        let meta = tbl.insert_single(
            9876,
            "curl.exe".to_owned(),
            r"C:\Windows\System32\curl.exe".to_owned(),
        );
        assert_eq!(meta.name_lower, "curl.exe");
        assert_eq!(meta.exe_path_lower, "c:/windows/system32/curl.exe");
        let cached = tbl.get(9876).unwrap();
        assert_eq!(cached.pid, 9876);
        assert_eq!(cached.ancestors_lower, vec!["curl.exe"]);
    }
}
