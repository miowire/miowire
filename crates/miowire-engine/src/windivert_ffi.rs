//! Dynamic WinDivert 2.2 FFI bindings verified against `WinDivert-2.2.2-A/include/windivert.h`.

use std::ffi::{CStr, c_void};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const WINDIVERT_LAYER_NETWORK: i32 = 0;
pub const WINDIVERT_LAYER_FLOW: i32 = 2;

pub const WINDIVERT_EVENT_FLOW_ESTABLISHED: u8 = 1;
pub const WINDIVERT_EVENT_FLOW_DELETED: u8 = 2;

pub const WINDIVERT_FLAG_SNIFF: u64 = 0x0001;
pub const WINDIVERT_FLAG_RECV_ONLY: u64 = 0x0004;

pub const WINDIVERT_SHUTDOWN_BOTH: i32 = 0x3;

pub const WINDIVERT_PARAM_QUEUE_LENGTH: i32 = 0;
pub const WINDIVERT_PARAM_QUEUE_TIME: i32 = 1;
pub const WINDIVERT_PARAM_QUEUE_SIZE: i32 = 2;

pub const WINDIVERT_MTU_MAX: usize = 40 + 0xFFFF;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct WinDivertDataNetwork {
    pub if_idx: u32,
    pub sub_if_idx: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct WinDivertDataFlow {
    pub endpoint_id: u64,
    pub parent_endpoint_id: u64,
    pub process_id: u32,
    pub local_addr: [u32; 4],
    pub remote_addr: [u32; 4],
    pub local_port: u16,
    pub remote_port: u16,
    pub protocol: u8,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub union WinDivertAddressUnion {
    pub network: WinDivertDataNetwork,
    pub flow: WinDivertDataFlow,
    pub reserved3: [u8; 64],
}

impl Default for WinDivertAddressUnion {
    fn default() -> Self {
        Self { reserved3: [0u8; 64] }
    }
}

/// Exact 80-byte binary layout matching `WINDIVERT_ADDRESS` in WinDivert 2.2.2 `windivert.h`.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct WinDivertAddress {
    pub timestamp: i64,
    /// Bits: Layer(0..8), Event(8..16), Sniffed(16), Outbound(17), Loopback(18), Impostor(19), IPv6(20), ...
    pub bitfield: u32,
    pub reserved2: u32,
    pub data: WinDivertAddressUnion,
}

impl Default for WinDivertAddress {
    fn default() -> Self {
        Self {
            timestamp: 0,
            bitfield: 0,
            reserved2: 0,
            data: WinDivertAddressUnion::default(),
        }
    }
}

impl WinDivertAddress {
    #[inline]
    pub fn event(&self) -> u8 {
        ((self.bitfield >> 8) & 0xFF) as u8
    }

    #[inline]
    pub fn outbound(&self) -> bool {
        ((self.bitfield >> 17) & 1) != 0
    }

    #[inline]
    pub fn loopback(&self) -> bool {
        ((self.bitfield >> 18) & 1) != 0
    }

    #[inline]
    pub fn ipv6(&self) -> bool {
        ((self.bitfield >> 20) & 1) != 0
    }
}

const _: () = assert!(std::mem::size_of::<WinDivertAddress>() == 80);

/// Converts WinDivert host-order 128-bit `LocalAddr` / `RemoteAddr` array into `IpAddr`.
pub fn flow_addr_to_ip(words: [u32; 4], is_ipv6: bool) -> IpAddr {
    // WinDivert stores FLOW addresses as a 128-bit host-order array where words[0] is lowest 32 bits.
    let mut bytes = [0u8; 16];
    bytes[0..4].copy_from_slice(&words[3].to_be_bytes());
    bytes[4..8].copy_from_slice(&words[2].to_be_bytes());
    bytes[8..12].copy_from_slice(&words[1].to_be_bytes());
    bytes[12..16].copy_from_slice(&words[0].to_be_bytes());
    let v6 = Ipv6Addr::from(bytes);
    if !is_ipv6 {
        if let Some(v4) = v6.to_ipv4_mapped() {
            return IpAddr::V4(v4);
        }
        if words[1] == 0 && words[2] == 0 && words[3] == 0 {
            return IpAddr::V4(Ipv4Addr::from(words[0]));
        }
    }
    IpAddr::V6(v6)
}

#[derive(Debug, Clone)]
pub struct DriverInspection {
    pub dir: String,
    pub files_present: bool,
    pub signature_valid: bool,
    pub version: String,
}

pub fn locate_windivert_dir() -> PathBuf {
    if let Ok(env_dir) = std::env::var("MIOWIRE_WINDIVERT_DIR").or_else(|_| std::env::var("MIOPIPE_WINDIVERT_DIR")) {
        let p = PathBuf::from(env_dir.trim());
        if p.join("WinDivert.dll").is_file() && p.join("WinDivert64.sys").is_file() {
            return p;
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent().map(Path::to_path_buf);
        for _ in 0..6 {
            if let Some(ref dir) = cur {
                if dir.join("WinDivert.dll").is_file() && dir.join("WinDivert64.sys").is_file() {
                    return dir.clone();
                }
                let bin = dir.join("bin");
                if bin.join("WinDivert.dll").is_file() && bin.join("WinDivert64.sys").is_file() {
                    return bin;
                }
                cur = dir.parent().map(Path::to_path_buf);
            }
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        let bin = cwd.join("bin");
        if bin.join("WinDivert.dll").is_file() && bin.join("WinDivert64.sys").is_file() {
            return bin;
        }
    }

    let manifest_bin = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../bin");
    if manifest_bin.join("WinDivert.dll").is_file()
        && manifest_bin.join("WinDivert64.sys").is_file()
    {
        return manifest_bin.canonicalize().unwrap_or(manifest_bin);
    }

    if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
        let bin = Path::new(&local_app).join("MioWire").join("bin");
        if bin.join("WinDivert.dll").is_file() && bin.join("WinDivert64.sys").is_file() {
            return bin;
        }
    }

    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../bin")
}

pub fn inspect_driver_files() -> DriverInspection {
    static CACHED: OnceLock<DriverInspection> = OnceLock::new();
    let dir = locate_windivert_dir();
    let dll_ok = dir.join("WinDivert.dll").is_file();
    let sys_path = dir.join("WinDivert64.sys");
    let sys_ok = sys_path.is_file();
    let files_present = dll_ok && sys_ok;

    if !files_present {
        return DriverInspection {
            dir: dir.to_string_lossy().into_owned(),
            files_present: false,
            signature_valid: false,
            version: "2.2.2 (missing)".to_owned(),
        };
    }

    CACHED
        .get_or_init(|| DriverInspection {
            dir: dir.to_string_lossy().into_owned(),
            files_present: true,
            signature_valid: verify_pe_authenticode(&sys_path),
            version: "2.2.2".to_owned(),
        })
        .clone()
}

#[cfg(windows)]
fn verify_pe_authenticode(sys_path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows_sys::core::GUID;

    #[repr(C)]
    struct WintrustFileInfo {
        cb_struct: u32,
        pcwsz_file_path: *const u16,
        h_file: HANDLE,
        pg_known_subject: *const GUID,
    }

    #[repr(C)]
    struct WintrustData {
        cb_struct: u32,
        p_policy_callback_data: *mut c_void,
        p_sip_client_data: *mut c_void,
        dw_ui_choice: u32,
        fdw_revocation_checks: u32,
        dw_union_choice: u32,
        p_file: *mut WintrustFileInfo,
        dw_state_action: u32,
        h_wvt_state_data: HANDLE,
        pwsz_url_reference: *mut u16,
        dw_prov_flags: u32,
        dw_ui_context: u32,
        p_signature_settings: *mut c_void,
    }

    // WINTRUST_ACTION_GENERIC_VERIFY_V2 {00AAC56B-CD44-11d0-8CC2-00C04FC295EE}
    const ACTION_VERIFY_V2: GUID = GUID {
        data1: 0x00AAC56B,
        data2: 0xCD44,
        data3: 0x11d0,
        data4: [0x8C, 0xC2, 0x00, 0xC0, 0x4F, 0xC2, 0x95, 0xEE],
    };

    type WinVerifyTrustFn = unsafe extern "system" fn(HANDLE, *const GUID, *mut c_void) -> i32;

    let dll_w: Vec<u16> = "wintrust.dll\0".encode_utf16().collect();
    unsafe {
        let hmod = LoadLibraryW(dll_w.as_ptr());
        if hmod.is_null() {
            return false;
        }
        let Some(proc) = GetProcAddress(hmod, b"WinVerifyTrust\0".as_ptr()) else {
            return false;
        };
        let win_verify_trust: WinVerifyTrustFn = std::mem::transmute(proc);

        let path_w: Vec<u16> = sys_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut file_info = WintrustFileInfo {
            cb_struct: std::mem::size_of::<WintrustFileInfo>() as u32,
            pcwsz_file_path: path_w.as_ptr(),
            h_file: std::ptr::null_mut(),
            pg_known_subject: std::ptr::null(),
        };
        let mut data = WintrustData {
            cb_struct: std::mem::size_of::<WintrustData>() as u32,
            p_policy_callback_data: std::ptr::null_mut(),
            p_sip_client_data: std::ptr::null_mut(),
            dw_ui_choice: 2,          // WTD_UI_NONE
            fdw_revocation_checks: 0, // WTD_REVOKE_NONE (offline fast check)
            dw_union_choice: 1,       // WTD_CHOICE_FILE
            p_file: &mut file_info,
            dw_state_action: 1, // WTD_STATEACTION_VERIFY
            h_wvt_state_data: std::ptr::null_mut(),
            pwsz_url_reference: std::ptr::null_mut(),
            dw_prov_flags: 0x0000_0040, // WTD_CACHE_ONLY_URL_RETRIEVAL
            dw_ui_context: 0,
            p_signature_settings: std::ptr::null_mut(),
        };
        let status = win_verify_trust(
            INVALID_HANDLE_VALUE,
            &ACTION_VERIFY_V2,
            (&mut data as *mut WintrustData).cast(),
        );
        data.dw_state_action = 2; // WTD_STATEACTION_CLOSE
        let _ = win_verify_trust(
            INVALID_HANDLE_VALUE,
            &ACTION_VERIFY_V2,
            (&mut data as *mut WintrustData).cast(),
        );
        status == 0
    }
}

#[cfg(not(windows))]
fn verify_pe_authenticode(_sys_path: &Path) -> bool {
    false
}

#[cfg(windows)]
pub mod api {
    use super::*;
    use std::ffi::CString;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{BOOL, GetLastError, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

    type FnOpen = unsafe extern "system" fn(*const i8, i32, i16, u64) -> HANDLE;
    type FnRecv =
        unsafe extern "system" fn(HANDLE, *mut c_void, u32, *mut u32, *mut WinDivertAddress) -> BOOL;
    type FnSend = unsafe extern "system" fn(
        HANDLE,
        *const c_void,
        u32,
        *mut u32,
        *const WinDivertAddress,
    ) -> BOOL;
    type FnShutdown = unsafe extern "system" fn(HANDLE, i32) -> BOOL;
    type FnClose = unsafe extern "system" fn(HANDLE) -> BOOL;
    type FnSetParam = unsafe extern "system" fn(HANDLE, i32, u64) -> BOOL;

    pub struct WinDivertLib {
        open_fn: FnOpen,
        recv_fn: FnRecv,
        send_fn: FnSend,
        shutdown_fn: FnShutdown,
        close_fn: FnClose,
        set_param_fn: FnSetParam,
    }

    unsafe impl Send for WinDivertLib {}
    unsafe impl Sync for WinDivertLib {}

    impl WinDivertLib {
        pub fn load() -> Result<&'static Self, String> {
            static LIB: OnceLock<Result<WinDivertLib, String>> = OnceLock::new();
            let res = LIB.get_or_init(|| {
                let dir = locate_windivert_dir();
                let dll_path = dir.join("WinDivert.dll");
                if !dll_path.is_file() {
                    return Err(format!("WinDivert.dll not found at {}", dll_path.display()));
                }
                if !dir.join("WinDivert64.sys").is_file() {
                    return Err(format!("WinDivert64.sys not found in {}", dir.display()));
                }
                let wide: Vec<u16> = dll_path
                    .as_os_str()
                    .encode_wide()
                    .chain(std::iter::once(0))
                    .collect();
                unsafe {
                    let hmod = LoadLibraryW(wide.as_ptr());
                    if hmod.is_null() {
                        return Err(format!(
                            "Failed to load {} (Win32 error {})",
                            dll_path.display(),
                            GetLastError()
                        ));
                    }
                    macro_rules! load_sym {
                        ($name:expr, $ty:ty) => {{
                            let ptr = GetProcAddress(hmod, $name.as_ptr())
                                .ok_or_else(|| format!("Missing symbol {:?}", CStr::from_ptr($name.as_ptr().cast())))?;
                            std::mem::transmute::<_, $ty>(ptr)
                        }};
                    }
                    Ok(WinDivertLib {
                        open_fn: load_sym!(b"WinDivertOpen\0", FnOpen),
                        recv_fn: load_sym!(b"WinDivertRecv\0", FnRecv),
                        send_fn: load_sym!(b"WinDivertSend\0", FnSend),
                        shutdown_fn: load_sym!(b"WinDivertShutdown\0", FnShutdown),
                        close_fn: load_sym!(b"WinDivertClose\0", FnClose),
                        set_param_fn: load_sym!(b"WinDivertSetParam\0", FnSetParam),
                    })
                }
            });
            match res {
                Ok(lib) => Ok(lib),
                Err(err) => Err(err.clone()),
            }
        }

        pub fn open(
            &'static self,
            filter: &str,
            layer: i32,
            priority: i16,
            flags: u64,
        ) -> Result<WinDivertHandle, String> {
            let c_filter = CString::new(filter).map_err(|_| "Invalid NUL in filter".to_owned())?;
            let h = unsafe { (self.open_fn)(c_filter.as_ptr(), layer, priority, flags) };
            if h.is_null() || h == INVALID_HANDLE_VALUE {
                let err = unsafe { GetLastError() };
                let hint = match err {
                    5 => "Access Denied (ERROR_ACCESS_DENIED) — requires Administrator privileges",
                    2 => "WinDivert64.sys driver file not found next to WinDivert.dll",
                    577 => "WinDivert64.sys driver signature verification failed",
                    _ => "WinDivertOpen failed",
                };
                return Err(format!("{hint} (Win32 error {err})"));
            }
            Ok(WinDivertHandle { handle: h, lib: self })
        }
    }

    pub struct WinDivertHandle {
        handle: HANDLE,
        lib: &'static WinDivertLib,
    }

    unsafe impl Send for WinDivertHandle {}
    unsafe impl Sync for WinDivertHandle {}

    impl WinDivertHandle {
        pub fn set_param(&self, param: i32, value: u64) -> bool {
            unsafe { (self.lib.set_param_fn)(self.handle, param, value) != 0 }
        }

        pub fn recv(&self, buf: &mut [u8], addr: &mut WinDivertAddress) -> Result<usize, u32> {
            let mut recv_len = 0u32;
            let ok = unsafe {
                (self.lib.recv_fn)(
                    self.handle,
                    buf.as_mut_ptr().cast(),
                    buf.len() as u32,
                    &mut recv_len,
                    addr as *mut WinDivertAddress,
                )
            };
            if ok != 0 {
                Ok(recv_len as usize)
            } else {
                Err(unsafe { GetLastError() })
            }
        }

        pub fn send(&self, packet: &[u8], addr: &WinDivertAddress) -> Result<usize, u32> {
            let mut sent_len = 0u32;
            let ok = unsafe {
                (self.lib.send_fn)(
                    self.handle,
                    packet.as_ptr().cast(),
                    packet.len() as u32,
                    &mut sent_len,
                    addr as *const WinDivertAddress,
                )
            };
            if ok != 0 {
                Ok(sent_len as usize)
            } else {
                Err(unsafe { GetLastError() })
            }
        }

        pub fn shutdown(&self) {
            unsafe {
                let _ = (self.lib.shutdown_fn)(self.handle, WINDIVERT_SHUTDOWN_BOTH);
            }
        }
    }

    impl Drop for WinDivertHandle {
        fn drop(&mut self) {
            unsafe {
                let _ = (self.lib.shutdown_fn)(self.handle, WINDIVERT_SHUTDOWN_BOTH);
                let _ = (self.lib.close_fn)(self.handle);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windivert_address_matches_80_byte_c_abi() {
        assert_eq!(std::mem::size_of::<WinDivertAddress>(), 80);
        let addr = WinDivertAddress {
            timestamp: 123,
            bitfield: (1 << 17) | (1 << 20) | (2 << 8),
            reserved2: 0,
            data: WinDivertAddressUnion::default(),
        };
        assert_eq!(addr.event(), 2);
        assert!(addr.outbound());
        assert!(!addr.loopback());
        assert!(addr.ipv6());
    }

    #[test]
    fn flow_addr_converts_ipv4_mapped_and_ipv6_correctly() {
        // IPv4-mapped ::ffff:192.168.1.50 stored in host-order words[0..4]
        let words = [0xC0A8_0132, 0x0000_FFFF, 0, 0];
        assert_eq!(
            flow_addr_to_ip(words, false),
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50))
        );

        // True IPv6 loopback ::1
        let v6_words = [1, 0, 0, 0];
        assert_eq!(flow_addr_to_ip(v6_words, true), IpAddr::V6(Ipv6Addr::LOCALHOST));
    }
}
