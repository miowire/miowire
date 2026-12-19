//! Per-machine Root CA persistence and dynamic SNI leaf certificate minting (LRU cached).

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use rcgen::{
    BasicConstraints, Certificate, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa,
    KeyPair, KeyUsagePurpose, SanType,
};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::DigitallySignedStruct;
use sha1::{Digest as Sha1Digest, Sha1};
use sha2::Sha256;

const LEAF_CACHE_CAPACITY: usize = 2048;

#[allow(deprecated)]
pub fn ensure_rustls_crypto_provider() {
    static INIT: OnceLock<()> = OnceLock::new();
    INIT.get_or_init(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

#[allow(deprecated)]
fn ring_provider() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

#[derive(Debug, Clone)]
pub struct CaMetadata {
    pub cert_dir: PathBuf,
    pub cert_pem_path: PathBuf,
    pub cert_cer_path: PathBuf,
    pub key_pem_path: PathBuf,
    pub sha1_thumbprint: String,
    pub sha256_fingerprint: String,
}

struct LeafCache {
    map: HashMap<String, Arc<rustls::ServerConfig>>,
    order: VecDeque<String>,
}

impl LeafCache {
    fn new() -> Self {
        Self {
            map: HashMap::with_capacity(256),
            order: VecDeque::with_capacity(256),
        }
    }

    fn get(&mut self, host: &str) -> Option<Arc<rustls::ServerConfig>> {
        self.map.get(host).cloned()
    }

    fn insert(&mut self, host: String, cfg: Arc<rustls::ServerConfig>) {
        if self.map.contains_key(&host) {
            self.map.insert(host, cfg);
            return;
        }
        while self.order.len() >= LEAF_CACHE_CAPACITY {
            if let Some(oldest) = self.order.pop_front() {
                self.map.remove(&oldest);
            }
        }
        self.order.push_back(host.clone());
        self.map.insert(host, cfg);
    }
}

#[derive(Debug)]
struct NoCertVerifier;

impl ServerCertVerifier for NoCertVerifier {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        vec![
            rustls::SignatureScheme::RSA_PKCS1_SHA256,
            rustls::SignatureScheme::RSA_PKCS1_SHA384,
            rustls::SignatureScheme::RSA_PKCS1_SHA512,
            rustls::SignatureScheme::ECDSA_NISTP256_SHA256,
            rustls::SignatureScheme::ECDSA_NISTP384_SHA384,
            rustls::SignatureScheme::ECDSA_NISTP521_SHA512,
            rustls::SignatureScheme::RSA_PSS_SHA256,
            rustls::SignatureScheme::RSA_PSS_SHA384,
            rustls::SignatureScheme::RSA_PSS_SHA512,
            rustls::SignatureScheme::ED25519,
        ]
    }
}

pub struct CaAuthority {
    meta: CaMetadata,
    ca_cert: Certificate,
    ca_key: KeyPair,
    ca_der: CertificateDer<'static>,
    leaf_cache: Mutex<LeafCache>,
    upstream_tls_alpn_h2: Arc<rustls::ClientConfig>,
    upstream_tls_http1: Arc<rustls::ClientConfig>,
    upstream_tls_h3: Arc<rustls::ClientConfig>,
    insecure_tls_alpn_h2: Arc<rustls::ClientConfig>,
    insecure_tls_http1: Arc<rustls::ClientConfig>,
    insecure_tls_h3: Arc<rustls::ClientConfig>,
}

fn hex_upper(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02X}");
    }
    s
}

fn build_root_store() -> rustls::RootCertStore {
    let mut store = rustls::RootCertStore::empty();
    store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    store
}

impl CaAuthority {
    pub fn load_or_create(cert_dir: &Path) -> Result<Self, String> {
        ensure_rustls_crypto_provider();
        fs::create_dir_all(cert_dir).map_err(|e| format!("create cert dir failed: {e}"))?;

        let key_pem_path = cert_dir.join("miowire-ca-key.pem");
        let cert_pem_path = cert_dir.join("miowire-ca-cert.pem");
        let cert_cer_path = cert_dir.join("miowire-ca.cer");

        let (ca_cert, ca_key, ca_der) =
            if key_pem_path.is_file() && cert_pem_path.is_file() {
                let key_pem = fs::read_to_string(&key_pem_path)
                    .map_err(|e| format!("read CA key failed: {e}"))?;
                let cert_pem = fs::read_to_string(&cert_pem_path)
                    .map_err(|e| format!("read CA cert failed: {e}"))?;
                let key_pair = KeyPair::from_pem(&key_pem)
                    .map_err(|e| format!("parse CA key failed: {e}"))?;
                let mut reader = std::io::BufReader::new(cert_pem.as_bytes());
                let ders: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut reader)
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| format!("parse CA DER failed: {e}"))?;
                let ca_der = ders
                    .into_iter()
                    .next()
                    .ok_or_else(|| "empty miowire-ca-cert.pem".to_owned())?;
                let ca_params = CertificateParams::from_ca_cert_pem(&cert_pem)
                    .map_err(|e| format!("parse CA params failed: {e}"))?;
                let ca_cert = ca_params
                    .self_signed(&key_pair)
                    .map_err(|e| format!("reconstruct CA issuer failed: {e}"))?;
                if !cert_cer_path.is_file() {
                    let _ = fs::write(&cert_cer_path, ca_der.as_ref());
                }
                (ca_cert, key_pair, ca_der)
            } else {
                let ca_key = KeyPair::generate().map_err(|e| format!("generate CA key: {e}"))?;
                let mut params = CertificateParams::default();
                params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
                params
                    .distinguished_name
                    .push(DnType::CommonName, "MioWire Local Proxy CA");
                params
                    .distinguished_name
                    .push(DnType::OrganizationName, "MioWire");
                params.key_usages = vec![
                    KeyUsagePurpose::KeyCertSign,
                    KeyUsagePurpose::CrlSign,
                    KeyUsagePurpose::DigitalSignature,
                ];
                let now = std::time::SystemTime::now();
                let ten_years = std::time::Duration::from_secs(60 * 60 * 24 * 365 * 10);
                params.not_before = (now - std::time::Duration::from_secs(3600)).into();
                params.not_after = (now + ten_years).into();

                let ca_cert = params
                    .self_signed(&ca_key)
                    .map_err(|e| format!("self-sign CA failed: {e}"))?;
                let ca_der = ca_cert.der().clone();
                fs::write(&key_pem_path, ca_key.serialize_pem())
                    .map_err(|e| format!("write CA key failed: {e}"))?;
                fs::write(&cert_pem_path, ca_cert.pem())
                    .map_err(|e| format!("write CA cert failed: {e}"))?;
                fs::write(&cert_cer_path, ca_der.as_ref())
                    .map_err(|e| format!("write CA cer failed: {e}"))?;
                (ca_cert, ca_key, ca_der)
            };

        let mut sha1 = Sha1::new();
        sha1.update(ca_der.as_ref());
        let sha1_thumbprint = hex_upper(&sha1.finalize());

        let mut sha256 = Sha256::new();
        sha256.update(ca_der.as_ref());
        let sha256_fingerprint = hex_upper(&sha256.finalize());

        let root_store = build_root_store();
        let prov = ring_provider();
        let mut tls_h2 = rustls::ClientConfig::builder_with_provider(prov.clone())
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("tls_h2 protocol versions: {e}"))?
            .with_root_certificates(root_store.clone())
            .with_no_client_auth();
        tls_h2.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];

        let mut tls_h1 = rustls::ClientConfig::builder_with_provider(prov.clone())
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("tls_h1 protocol versions: {e}"))?
            .with_root_certificates(root_store.clone())
            .with_no_client_auth();
        tls_h1.alpn_protocols = vec![b"http/1.1".to_vec()];

        let mut tls_h3 = rustls::ClientConfig::builder_with_provider(prov.clone())
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("tls_h3 protocol versions: {e}"))?
            .with_root_certificates(root_store)
            .with_no_client_auth();
        tls_h3.alpn_protocols = vec![b"h3".to_vec()];
        tls_h3.enable_early_data = true;

        let verifier = Arc::new(NoCertVerifier);
        let mut insecure_h2 = rustls::ClientConfig::builder_with_provider(prov.clone())
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("insecure_h2 protocol versions: {e}"))?
            .dangerous()
            .with_custom_certificate_verifier(verifier.clone())
            .with_no_client_auth();
        insecure_h2.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];

        let mut insecure_h1 = rustls::ClientConfig::builder_with_provider(prov.clone())
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("insecure_h1 protocol versions: {e}"))?
            .dangerous()
            .with_custom_certificate_verifier(verifier.clone())
            .with_no_client_auth();
        insecure_h1.alpn_protocols = vec![b"http/1.1".to_vec()];

        let mut insecure_h3 = rustls::ClientConfig::builder_with_provider(prov)
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("insecure_h3 protocol versions: {e}"))?
            .dangerous()
            .with_custom_certificate_verifier(verifier)
            .with_no_client_auth();
        insecure_h3.alpn_protocols = vec![b"h3".to_vec()];
        insecure_h3.enable_early_data = true;

        Ok(Self {
            meta: CaMetadata {
                cert_dir: cert_dir.to_path_buf(),
                cert_pem_path,
                cert_cer_path,
                key_pem_path,
                sha1_thumbprint,
                sha256_fingerprint,
            },
            ca_cert,
            ca_key,
            ca_der,
            leaf_cache: Mutex::new(LeafCache::new()),
            upstream_tls_alpn_h2: Arc::new(tls_h2),
            upstream_tls_http1: Arc::new(tls_h1),
            upstream_tls_h3: Arc::new(tls_h3),
            insecure_tls_alpn_h2: Arc::new(insecure_h2),
            insecure_tls_http1: Arc::new(insecure_h1),
            insecure_tls_h3: Arc::new(insecure_h3),
        })
    }

    pub fn metadata(&self) -> &CaMetadata {
        &self.meta
    }

    pub fn upstream_client_config(&self, allow_h2: bool) -> Arc<rustls::ClientConfig> {
        if allow_h2 {
            self.upstream_tls_alpn_h2.clone()
        } else {
            self.upstream_tls_http1.clone()
        }
    }

    pub fn insecure_upstream_client_config(&self, allow_h2: bool) -> Arc<rustls::ClientConfig> {
        if allow_h2 {
            self.insecure_tls_alpn_h2.clone()
        } else {
            self.insecure_tls_http1.clone()
        }
    }

    pub fn upstream_client_config_h3(&self) -> Arc<rustls::ClientConfig> {
        self.upstream_tls_h3.clone()
    }

    pub fn insecure_upstream_client_config_h3(&self) -> Arc<rustls::ClientConfig> {
        self.insecure_tls_h3.clone()
    }

    pub fn ca_der(&self) -> CertificateDer<'static> {
        self.ca_der.clone()
    }

    fn build_leaf_server_config(&self, key: &str, alpn: Vec<Vec<u8>>) -> Result<Arc<rustls::ServerConfig>, String> {
        let mut params = CertificateParams::default();
        params.distinguished_name.push(DnType::CommonName, key);
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        params.key_usages = vec![
            KeyUsagePurpose::DigitalSignature,
            KeyUsagePurpose::KeyEncipherment,
        ];
        if let Ok(ip) = key.parse::<IpAddr>() {
            params.subject_alt_names.push(SanType::IpAddress(ip));
        } else {
            let dns = rcgen::Ia5String::try_from(key.to_owned())
                .map_err(|e| format!("invalid SNI DNS name `{key}`: {e}"))?;
            params.subject_alt_names.push(SanType::DnsName(dns));
        }
        let now = std::time::SystemTime::now();
        params.not_before = (now - std::time::Duration::from_secs(3600)).into();
        params.not_after = (now + std::time::Duration::from_secs(60 * 60 * 24 * 390)).into();

        let leaf_key = KeyPair::generate().map_err(|e| format!("generate leaf key: {e}"))?;
        let leaf_cert = params
            .signed_by(&leaf_key, &self.ca_cert, &self.ca_key)
            .map_err(|e| format!("sign leaf cert `{key}` failed: {e}"))?;

        let cert_chain = vec![leaf_cert.der().clone(), self.ca_der.clone()];
        let priv_key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(leaf_key.serialize_der()));
        let mut server_cfg = rustls::ServerConfig::builder_with_provider(ring_provider())
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("server tls protocol versions: {e}"))?
            .with_no_client_auth()
            .with_single_cert(cert_chain, priv_key)
            .map_err(|e| format!("build rustls ServerConfig failed: {e}"))?;
        server_cfg.alpn_protocols = alpn;
        Ok(Arc::new(server_cfg))
    }

    pub fn server_config_for_host_h3(&self, host: &str) -> Result<Arc<rustls::ServerConfig>, String> {
        let key = host.trim().to_ascii_lowercase();
        self.build_leaf_server_config(&key, vec![b"h3".to_vec()])
    }

    pub fn server_config_for_host(&self, host: &str) -> Result<Arc<rustls::ServerConfig>, String> {
        let key = host.trim().to_ascii_lowercase();
        if let Ok(mut guard) = self.leaf_cache.lock() {
            if let Some(existing) = guard.get(&key) {
                return Ok(existing);
            }
        }
        let arc_cfg = self.build_leaf_server_config(&key, vec![b"h2".to_vec(), b"http/1.1".to_vec()])?;
        if let Ok(mut guard) = self.leaf_cache.lock() {
            guard.insert(key, arc_cfg.clone());
        }
        Ok(arc_cfg)
    }
}
