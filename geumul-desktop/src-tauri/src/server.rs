// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Julia Valenti

//! What the app reads from geumul, with no Tauri in it: the first line of
//! `geumul --json app`, whether a server answers on its port, and whether
//! `geumul --json doctor` found the browser `render` needs.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use serde::Deserialize;

/// The first line `geumul --json app` prints: where the server is, and
/// whether it was already running (then `geumul app` exits, and the server
/// isn't the app's to stop).
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Started {
    pub url: String,
    pub port: u16,
    pub reused: bool,
}

pub fn parse_started(line: &str) -> Option<Started> {
    let started: Started = serde_json::from_str(line.trim()).ok()?;
    // Only a page on this machine: the window loads whatever this names.
    let url = url::Url::parse(&started.url).ok()?;
    (url.scheme() == "http" && url.host_str() == Some("127.0.0.1")).then_some(started)
}

/// Whether a geumul server answers `GET /api/health` on this port, within
/// `timeout`. It checks the Host header, so the request names 127.0.0.1:port.
pub fn healthy(port: u16, timeout: Duration) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, timeout) else { return false };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let request = format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut head = [0u8; 64];
    let mut got = 0;
    while got < 12 {
        match stream.read(&mut head[got..]) {
            Ok(0) | Err(_) => break,
            Ok(n) => got += n,
        }
    }
    let status = String::from_utf8_lossy(&head[..got]);
    status.starts_with("HTTP/1.1 200") || status.starts_with("HTTP/1.0 200")
}

#[derive(Deserialize)]
struct Doctor {
    checks: Vec<Check>,
}

#[derive(Deserialize)]
struct Check {
    name: String,
    ok: bool,
}

/// Whether `geumul --json doctor` says a browser starts; `None` when its
/// output isn't doctor's.
pub fn browser_ok(doctor_json: &str) -> Option<bool> {
    let doctor: Doctor = serde_json::from_str(doctor_json.trim()).ok()?;
    doctor.checks.iter().find(|c| c.name == "browser").map(|c| c.ok)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn reads_the_first_line_of_geumul_app() {
        let line = r#"{"url": "http://127.0.0.1:5180/", "port": 5180, "reused": true, "ms": 41}"#;
        assert_eq!(
            parse_started(line),
            Some(Started { url: "http://127.0.0.1:5180/".into(), port: 5180, reused: true })
        );
        // Anything else is no answer: geumul's warnings, another host.
        assert_eq!(parse_started("[geumul] warn: the running server is geumul 0.1.0"), None);
        assert_eq!(parse_started(r#"{"url": "http://example.com/", "port": 80, "reused": false}"#), None);
    }

    fn answer(status: &'static str) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            if let Ok((mut s, _)) = listener.accept() {
                let mut buf = [0u8; 512];
                let n = s.read(&mut buf).unwrap_or(0);
                let request = String::from_utf8_lossy(&buf[..n]).to_string();
                let reply = if request.contains(&format!("Host: 127.0.0.1:{port}\r\n")) {
                    status
                } else {
                    "421 Misdirected Request"
                };
                let _ = s.write_all(format!("HTTP/1.1 {reply}\r\nContent-Length: 0\r\n\r\n").as_bytes());
            }
        });
        port
    }

    #[test]
    fn a_server_is_healthy_when_it_answers_200() {
        assert!(healthy(answer("200 OK"), Duration::from_secs(2)));
        assert!(!healthy(answer("503 Service Unavailable"), Duration::from_secs(2)));
        // Nothing listening.
        let free = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        assert!(!healthy(free, Duration::from_millis(300)));
    }

    #[test]
    fn reads_the_browser_check_from_doctor() {
        let doctor = r#"{"ok": false, "checks": [{"name": "geumul", "ok": true, "detail": "0.1.0"}, {"name": "browser", "ok": false, "detail": "none starts"}]}"#;
        assert_eq!(browser_ok(doctor), Some(false));
        assert_eq!(browser_ok(&doctor.replace("false, \"detail\": \"none", "true, \"detail\": \"none")), Some(true));
        assert_eq!(browser_ok("not json"), None);
    }
}
