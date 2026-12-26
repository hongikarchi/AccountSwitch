//! One HTTPS client, used against a server of the measuring script on this computer, never a real
//! service. The first request goes with the roots a real engine would trust: the server is unknown
//! to them, so it must be refused, and the roots and the check of a chain have been loaded. The
//! others trust the script's own root and get an answer.

use std::{env, fs, sync::Once, time::Duration};

use ureq::{
    tls::{Certificate, RootCerts, TlsConfig, TlsProvider},
    Agent,
};

use crate::data::Answer;

pub struct Service {
    url: String,
    usual: Agent,
    own: Agent,
    refused: Once,
}

impl Service {
    /// `PROBE_HTTPS_URL` and `PROBE_HTTPS_ROOT`, the file of the script's own root. None: no request.
    pub fn from_env() -> Option<Self> {
        let url = env::var("PROBE_HTTPS_URL").ok()?;
        let root = fs::read(env::var_os("PROBE_HTTPS_ROOT")?).ok()?;
        let root = Certificate::from_pem(&root).ok()?.to_owned();
        #[cfg(feature = "bundled-tls")]
        let (provider, usual) = (TlsProvider::Rustls, RootCerts::WebPki);
        #[cfg(not(feature = "bundled-tls"))]
        let (provider, usual) = (TlsProvider::NativeTls, RootCerts::PlatformVerifier);
        let agent = |roots| {
            let tls = TlsConfig::builder().provider(provider).root_certs(roots).build();
            Agent::config_builder()
                .tls_config(tls)
                .timeout_global(Some(Duration::from_secs(20)))
                .proxy(None)
                .build()
                .new_agent()
        };
        Some(Self {
            url,
            usual: agent(usual),
            own: agent(RootCerts::from([root])),
            refused: Once::new(),
        })
    }

    pub fn usage(&self) -> Result<Answer, String> {
        self.refused.call_once(|| {
            if self.usual.get(&self.url).call().is_ok() {
                eprintln!("https: a server no root knows was trusted");
            }
        });
        let mut response = self.own.get(&self.url).call().map_err(|e| e.to_string())?;
        let text = response.body_mut().read_to_string().map_err(|e| e.to_string())?;
        serde_json::from_str(&text).map_err(|e| e.to_string())
    }
}
