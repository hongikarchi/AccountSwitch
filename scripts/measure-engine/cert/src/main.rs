//! `probe-cert <folder>` writes root.pem, cert.pem and key.pem for "localhost", good for a week.

use std::{env, error::Error, fs, path::PathBuf};

use rcgen::{
    BasicConstraints, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa, Issuer, KeyPair,
    KeyUsagePurpose,
};
use time::{Duration, OffsetDateTime};

fn main() -> Result<(), Box<dyn Error>> {
    let folder = PathBuf::from(env::args_os().nth(1).ok_or("which folder?")?);
    let now = OffsetDateTime::now_utc();
    let params = |names: Vec<String>, title: &str| -> Result<CertificateParams, rcgen::Error> {
        let mut params = CertificateParams::new(names)?;
        params.distinguished_name.push(DnType::CommonName, title);
        params.not_before = now - Duration::days(1);
        params.not_after = now + Duration::days(7);
        Ok(params)
    };
    let mut root = params(Vec::new(), "AccountSwitch probe root")?;
    root.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
    root.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    let root_key = KeyPair::generate()?;
    let root_cert = root.self_signed(&root_key)?;

    let mut leaf = params(vec!["localhost".into()], "localhost")?;
    leaf.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    leaf.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    let leaf_key = KeyPair::generate()?;
    let leaf_cert = leaf.signed_by(&leaf_key, &Issuer::new(root, root_key))?;

    fs::write(folder.join("root.pem"), root_cert.pem())?;
    fs::write(folder.join("cert.pem"), leaf_cert.pem())?;
    fs::write(folder.join("key.pem"), leaf_key.serialize_pem())?;
    Ok(())
}
