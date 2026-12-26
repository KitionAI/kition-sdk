//! regressions/issue-company-certificates: a company's proxy signs every HTTPS connection with a
//! certificate of the company's own, which the system trusts and the Mozilla certificates built into
//! `kition` do not have. The index and the kits are read over it all the same.
//!
//! Linux, where one variable (`SSL_CERT_FILE`) says what the system trusts; `openssl` makes the
//! certificates.
#![cfg(target_os = "linux")]

mod support;

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use support::{IndexBuilder, kit_archive, kition, run};

fn openssl(dir: &Path, arguments: &str) {
    let output = std::process::Command::new("openssl").args(arguments.split(' ')).current_dir(dir).output().expect("openssl runs");
    assert!(output.status.success(), "openssl {arguments}: {}", String::from_utf8_lossy(&output.stderr));
}

/// `ca.pem`, the company's certificate, and `site.pem` with `site.key`, signed by it for 127.0.0.1.
fn certificates(dir: &Path) {
    std::fs::write(dir.join("ca.ext"), "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\nsubjectKeyIdentifier=hash\n").unwrap();
    std::fs::write(dir.join("site.ext"), "basicConstraints=CA:FALSE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n").unwrap();
    for name in ["ca", "site"] {
        openssl(dir, &format!("req -new -newkey rsa:2048 -nodes -keyout {name}.key -out {name}.csr -subj /CN={name}"));
    }
    openssl(dir, "x509 -req -in ca.csr -signkey ca.key -extfile ca.ext -days 2 -out ca.pem");
    openssl(dir, "x509 -req -in site.csr -CA ca.pem -CAkey ca.key -CAcreateserial -extfile site.ext -days 2 -out site.pem");
}

/// Serves the files of `folder` over HTTPS with the certificate `site.pem` of `keys`: its address.
fn serve(folder: PathBuf, keys: &Path) -> String {
    let chain = vec![CertificateDer::from_pem_file(keys.join("site.pem")).unwrap()];
    let key = PrivateKeyDer::from_pem_file(keys.join("site.key")).unwrap();
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(chain, key)
        .unwrap();
    let config = Arc::new(config);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("https://{}/", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let connection = rustls::ServerConnection::new(Arc::clone(&config)).unwrap();
            let mut reader = BufReader::new(rustls::StreamOwned::new(connection, stream));
            let mut line = String::new();
            // A client that does not trust the certificate goes away here.
            if reader.read_line(&mut line).is_err() {
                continue;
            }
            let mut header = String::new();
            while reader.read_line(&mut header).is_ok_and(|read| read > 2) {
                header.clear();
            }
            let path = line.split(' ').nth(1).unwrap_or_default().trim_start_matches('/').to_owned();
            let (status, body) = std::fs::read(folder.join(path)).map_or(("404 Not Found", Vec::new()), |body| ("200 OK", body));
            let stream = reader.get_mut();
            let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            let _ = stream.write_all(&body);
            stream.conn.send_close_notify();
            let _ = stream.flush();
        }
    });
    address
}

#[test]
fn downloads_trust_the_certificates_the_system_trusts() {
    let dir = tempfile::tempdir().unwrap();
    let served = dir.path().join("served");
    std::fs::create_dir_all(&served).unwrap();
    certificates(dir.path());
    let kit = kit_archive("fake", "0.1.0", "kition-kit/1", "kfake", "kition-fake", b"the real one");
    IndexBuilder::new().kit(&served, "fake", "kfake", &[("0.1.0", "kition-kit/1", kit)]).write(&served);
    let address = serve(served, dir.path());
    let install = |home: &str| {
        let mut command = kition(&dir.path().join(home));
        command.env("KITION_NPM_REGISTRY", &address).args(["kit", "install", "fake", "--index", &format!("{address}kits-index.json")]);
        command
    };
    let (ok, out, err) = run(install("company").env("SSL_CERT_FILE", dir.path().join("ca.pem")));
    assert!(ok && out.contains("installed fake 0.1.0"), "{out}{err}");
    // A certificate the system does not trust is refused as before.
    let (ok, _, err) = run(install("other").env_remove("SSL_CERT_FILE").env_remove("SSL_CERT_DIR"));
    assert!(!ok && err.contains("cannot reach"), "{err}");
    // The system names certificates that do not load, or none: the built-in ones do not stand in for them.
    // (cargo names the system's folder of them to the tests it runs.)
    std::fs::write(dir.path().join("none.pem"), "").unwrap();
    for file in ["missing.pem", "none.pem"] {
        let (ok, _, err) = run(install("unread").env("SSL_CERT_FILE", dir.path().join(file)).env_remove("SSL_CERT_DIR"));
        assert!(!ok && err.contains("No CA certificates were loaded from the system"), "{file}: {err}");
    }
}
