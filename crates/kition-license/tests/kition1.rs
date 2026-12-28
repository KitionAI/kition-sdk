//! `KITION1` licences: signing round trip, every verification failure, renewals, and the status
//! table. Signed with obviously fake test seeds, never production keys. Built with the
//! `test-licences` feature (this crate's dev-dependency on itself); what a release build does with
//! a test licence is checked in the module's own unit tests.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signer, SigningKey};
use kition_license::kition1::{
    Customer, DEFAULT_GRACE_DAYS, Env, Error, Licence, MAX_TOKEN_LEN, Product, PublicKey, State, Term, Verified, assemble, decode, encode_payload,
    status, verify, verify_pinned,
};

const PROD_SEED: [u8; 32] = [11; 32];
const TEST_SEED: [u8; 32] = [12; 32];
const OTHER_SEED: [u8; 32] = [13; 32];
const NOW: u64 = 1_800_000_000;
const DAY: u64 = 86_400;

fn keys() -> Vec<PublicKey> {
    vec![
        PublicKey { kid: "prod-1", env: Env::Prod, key: SigningKey::from_bytes(&PROD_SEED).verifying_key().to_bytes() },
        PublicKey { kid: "test-1", env: Env::Test, key: SigningKey::from_bytes(&TEST_SEED).verifying_key().to_bytes() },
    ]
}

fn one(connections: u32) -> Licence {
    Licence {
        connections: Some(connections),
        customer: Customer { email: "it@example.com".into(), org: "Example & Co".into() },
        domains: vec!["one.example.com".into()],
        env: Env::Prod,
        expires_at: NOW + 365 * DAY,
        grace_days: DEFAULT_GRACE_DAYS,
        issued_at: NOW - DAY,
        kid: "prod-1".into(),
        lid: "lic_one_1".into(),
        product: Product::One,
        starts_at: NOW - DAY,
        v: 1,
    }
}

fn sign_bytes(payload: &[u8], seed: &[u8; 32]) -> String {
    assemble(payload, &SigningKey::from_bytes(seed).sign(payload).to_bytes())
}

fn sign(licence: &Licence, seed: &[u8; 32]) -> String {
    sign_bytes(&encode_payload(licence), seed)
}

fn check(token: &str, product: Product) -> Result<Verified, Error> {
    verify(token, &keys(), product)
}

/// `licence`, signed with the production seed and verified: what `status` takes.
fn verified(licence: &Licence) -> Verified {
    check(&sign(licence, &PROD_SEED), licence.product).unwrap()
}

/// A licence from `starts_at` to `expires_at` (`issued_at` at the start).
fn dated(licence: Licence, starts_at: u64, expires_at: u64) -> Licence {
    Licence { starts_at, issued_at: starts_at, expires_at, ..licence }
}

#[test]
fn round_trip() {
    let licence = one(33);
    let token = sign(&licence, &PROD_SEED);
    assert!(token.starts_with("KITION1."));
    assert_eq!(*check(&token, Product::One).unwrap(), licence);
    assert_eq!(check(&format!("  {token}\n"), Product::One).unwrap().as_ref(), &licence);
    assert_eq!(*decode(&token).unwrap(), licence);
}

/// Tokens Kition Console signs (its internal/licence vectors): seeds 1..=32 (`test-1`) and
/// 33..=64 (`prod-1`), Go's canonical JSON, deterministic Ed25519. They verify here and re-encode
/// to the exact signed payload bytes.
#[test]
fn console_vectors_verify_and_re_encode_byte_for_byte() {
    let seed = |first: u8| -> [u8; 32] { core::array::from_fn(|i| first + i as u8) };
    let keys = [
        PublicKey { kid: "test-1", env: Env::Test, key: SigningKey::from_bytes(&seed(1)).verifying_key().to_bytes() },
        PublicKey { kid: "prod-1", env: Env::Prod, key: SigningKey::from_bytes(&seed(33)).verifying_key().to_bytes() },
    ];
    let vectors = [
        "KITION1.eyJjb25uZWN0aW9ucyI6MzMsImN1c3RvbWVyIjp7ImVtYWlsIjoiaXRAZXhhbXBsZS5jb20iLCJvcmciOiJFeGFtcGxlICYgQ28ifSwiZG9tYWlucyI6WyJvbmUuZXhhbXBsZS5jb20iXSwiZW52IjoidGVzdCIsImV4cGlyZXNfYXQiOjE4MzE1MzYwMDAsImdyYWNlX2RheXMiOjE0LCJpc3N1ZWRfYXQiOjE3OTk5MTM2MDAsImtpZCI6InRlc3QtMSIsImxpZCI6ImxpY19vbmVfMSIsInByb2R1Y3QiOiJvbmUiLCJzdGFydHNfYXQiOjE3OTk5MTM2MDAsInYiOjF9.vIKkpqK6Z02mkCsoqJ2QDdKoyAlVAaTlDQs2001p-4WCpu5uOJy_qF5uowhiAa4YaMEDYuZ1_d02VOuvOM4HAA",
        "KITION1.eyJjb25uZWN0aW9ucyI6MjUwLCJjdXN0b21lciI6eyJlbWFpbCI6Im9wc0DkvovjgYguanAiLCJvcmciOiJLaXRpb24gXCLmtYvor5VcIlxuPEx0ZD5cXFx1MDAwMSJ9LCJkb21haW5zIjpbIjEwLjAuMC41IiwieG4tLTB6d201NmQuZXhhbXBsZSJdLCJlbnYiOiJwcm9kIiwiZXhwaXJlc19hdCI6MTgzMTUzNjAwMCwiZ3JhY2VfZGF5cyI6MTQsImlzc3VlZF9hdCI6MTgwMDAwMDAwMCwia2lkIjoicHJvZC0xIiwibGlkIjoibGljX29uZV9CLTIiLCJwcm9kdWN0Ijoib25lIiwic3RhcnRzX2F0IjoxODAwMDAwMDAwLCJ2IjoxfQ.HCEGXqdHOiA7w3WGSlSUP4zaSvsLiHiCPK-4yc9qHAIgNF74Zep7yvb0QOACjuDpo7kuYUl73eruQGAycPQjDg",
    ];
    for token in vectors {
        let licence = verify(token, &keys, Product::One).unwrap();
        let (payload, _) = token.strip_prefix("KITION1.").unwrap().split_once('.').unwrap();
        assert_eq!(encode_payload(&licence), URL_SAFE_NO_PAD.decode(payload).unwrap(), "{token}");
    }
    assert_eq!(verify(vectors[1], &keys, Product::One).unwrap().customer.org, "Kition \"测试\"\n<Ltd>\\\u{1}");
}

#[test]
fn the_compiled_keys_know_no_test_seed() {
    // PROD_KEYS and TEST_KEYS are empty until a maintainer makes the pairs: nothing verifies yet.
    assert_eq!(verify_pinned(&sign(&one(33), &PROD_SEED), Product::One).unwrap_err(), Error::UnknownKey);
}

#[test]
fn the_payload_is_canonical_json() {
    let json = String::from_utf8(encode_payload(&one(33))).unwrap();
    assert_eq!(
        json,
        r#"{"connections":33,"customer":{"email":"it@example.com","org":"Example & Co"},"domains":["one.example.com"],"env":"prod","expires_at":1831536000,"grace_days":14,"issued_at":1799913600,"kid":"prod-1","lid":"lic_one_1","product":"one","starts_at":1799913600,"v":1}"#
    );
}

#[test]
fn the_signature_covers_the_exact_bytes_whatever_their_key_order() {
    // Console writes canonical JSON, but the verifier never re-serializes: any order it signed verifies.
    let payload = br#"{"v":1,"connections":11,"lid":"lic_x","kid":"prod-1","product":"one","customer":{"org":"X","email":"a@x.io"},"domains":["x.io"],"issued_at":1,"starts_at":1,"expires_at":2000000000,"env":"prod"}"#;
    let licence = check(&sign_bytes(payload, &PROD_SEED), Product::One).unwrap();
    assert_eq!(licence.grace_days, 14, "grace_days defaults to 14");
    assert_eq!(licence.connections, Some(11));
}

#[test]
fn tampering_breaks_the_signature() {
    let token = sign(&one(11), &PROD_SEED);
    let mut more = one(11);
    more.connections = Some(1_000);
    let (_, signature) = token.rsplit_once('.').unwrap();
    let forged = format!("KITION1.{}.{signature}", URL_SAFE_NO_PAD.encode(encode_payload(&more)));
    assert_eq!(check(&forged, Product::One), Err(Error::Signature));
    assert_eq!(check(&sign(&one(11), &OTHER_SEED), Product::One), Err(Error::Signature), "signed by a key not the kid's");
}

#[test]
fn malformed_tokens() {
    let token = sign(&one(11), &PROD_SEED);
    let without_prefix = token.strip_prefix("KITION1.").unwrap();
    for bad in ["", "KITION1.", "KITION1..", "not-a-licence", without_prefix, &format!("{token}.x"), &format!("KITION1.!!!.{}", "a")] {
        assert_eq!(check(bad, Product::One), Err(Error::Malformed), "{bad:?}");
    }
    let features = br#"{"connections":11,"customer":{"email":"a@x.io","org":"X"},"domains":["x.io"],"env":"prod","expires_at":2000000000,"features":["sso"],"issued_at":1,"kid":"prod-1","lid":"l","product":"one","starts_at":1,"v":1}"#;
    assert_eq!(check(&sign_bytes(features, &PROD_SEED), Product::One), Err(Error::Malformed), "no features field");
    let mut no_connections = one(11);
    no_connections.connections = None;
    assert_eq!(check(&sign(&no_connections, &PROD_SEED), Product::One), Err(Error::Malformed));
    let tier = br#"{"connections":11,"customer":{"email":"a@x.io","org":"X"},"domains":["x.io"],"env":"prod","expires_at":2000000000,"issued_at":1,"kid":"prod-1","lid":"l","product":"one","starts_at":1,"tier":"business","v":1}"#;
    assert_eq!(check(&sign_bytes(tier, &PROD_SEED), Product::One), Err(Error::Malformed), "no tier field");
    let mut backwards = one(11);
    backwards.starts_at = backwards.expires_at;
    assert_eq!(check(&sign(&backwards, &PROD_SEED), Product::One), Err(Error::Malformed));
}

#[test]
fn a_one_licence_covers_more_than_the_free_10() {
    assert_eq!(check(&sign(&one(10), &PROD_SEED), Product::One), Err(Error::Malformed));
    assert!(check(&sign(&one(11), &PROD_SEED), Product::One).is_ok());
}

#[test]
fn ids_are_short_and_plain() {
    for lid in ["", " lic_1", "lic 1", "lic_1\n", "lic.1", "lïc", &"a".repeat(65)] {
        let licence = Licence { lid: lid.into(), ..one(11) };
        assert_eq!(check(&sign(&licence, &PROD_SEED), Product::One), Err(Error::Malformed), "lid {lid:?}");
    }
    let padded = Licence { kid: " prod-1".into(), ..one(11) };
    assert_eq!(check(&sign(&padded, &PROD_SEED), Product::One), Err(Error::Malformed));
    let fine = Licence { lid: format!("Lic_{}-9", "a".repeat(58)), ..one(11) };
    assert!(check(&sign(&fine, &PROD_SEED), Product::One).is_ok());
}

#[test]
fn a_licence_names_the_domains_it_is_for() {
    let named = |domains: &[&str]| Licence { domains: domains.iter().map(|domain| (*domain).into()).collect(), ..one(11) };
    let accepts = |domains: &[&str]| check(&sign(&named(domains), &PROD_SEED), Product::One);
    let longest = format!("{0}.{0}.{0}.{1}", "a".repeat(63), "b".repeat(61));
    assert_eq!(longest.len(), 253);
    for fine in ["one.example.com", "localhost", "10.0.0.5", "xn--fiq228c.example", "a-b.c1", longest.as_str()] {
        assert!(accepts(&[fine]).is_ok(), "{fine}");
    }
    let too_long = format!("{longest}b");
    let label = format!("{}.com", "a".repeat(64));
    for bad in [
        "",
        " ",
        "One.example.com",
        "https://one.example.com",
        "one.example.com:8443",
        "one.example.com/",
        "*.example.com",
        "example.com.",
        ".example.com",
        "a..b",
        "-a.com",
        "a-.com",
        "a_b.com",
        "[::1]",
        "例子.com",
        &too_long,
        &label,
    ] {
        assert_eq!(accepts(&[bad]), Err(Error::Malformed), "{bad:?}");
        assert_eq!(accepts(&["one.example.com", bad]), Err(Error::Malformed), "{bad:?} second");
    }
    let many: Vec<String> = (0..11).map(|n| format!("one{n}.example.com")).collect();
    let many: Vec<&str> = many.iter().map(String::as_str).collect();
    assert!(accepts(&many[..10]).is_ok());
    assert_eq!(accepts(&many), Err(Error::Malformed));
    assert_eq!(accepts(&[]), Err(Error::Malformed));
    let without = br#"{"connections":11,"customer":{"email":"a@x.io","org":"X"},"env":"prod","expires_at":2000000000,"issued_at":1,"kid":"prod-1","lid":"l","product":"one","starts_at":1,"v":1}"#;
    assert_eq!(check(&sign_bytes(without, &PROD_SEED), Product::One), Err(Error::Malformed), "the claim is required");
}

#[test]
fn a_domain_covers_itself_alone() {
    let licence = Licence { domains: vec!["example.com".into(), "test.example.com".into()], ..one(11) };
    assert!(licence.covers("example.com") && licence.covers("test.example.com"));
    for other in ["www.example.com", "a.test.example.com", "com", "example.com.evil.io", "notexample.com", "EXAMPLE.com", ""] {
        assert!(!licence.covers(other), "{other:?}");
    }
}

#[test]
fn an_overlong_token_is_refused_before_decoding() {
    let token = sign(&Licence { customer: Customer { email: "a@x.io".into(), org: "X".repeat(MAX_TOKEN_LEN) }, ..one(11) }, &PROD_SEED);
    assert!(token.len() > MAX_TOKEN_LEN);
    assert_eq!(check(&token, Product::One), Err(Error::Malformed));
    assert_eq!(decode(&token).unwrap_err(), Error::Malformed);
}

#[test]
fn another_version() {
    let payload = br#"{"v":2,"anything":"new"}"#;
    assert_eq!(check(&sign_bytes(payload, &PROD_SEED), Product::One), Err(Error::Version));
}

#[test]
fn wrong_kid() {
    let mut licence = one(11);
    licence.kid = "prod-9".into();
    assert_eq!(check(&sign(&licence, &PROD_SEED), Product::One), Err(Error::UnknownKey));
}

#[test]
fn a_test_build_takes_test_licences() {
    let licence = Licence { env: Env::Test, kid: "test-1".into(), ..one(11) };
    assert_eq!(*check(&sign(&licence, &TEST_SEED), Product::One).unwrap(), licence);
}

#[test]
fn a_test_key_cannot_sign_a_production_licence() {
    let licence = Licence { kid: "test-1".into(), ..one(11) };
    assert_eq!(check(&sign(&licence, &TEST_SEED), Product::One), Err(Error::KeyEnv));
}

#[test]
fn a_licence_for_another_product_is_malformed() {
    // Kition One is the only licensed product: any other `product` is not a licence.
    for product in ["server", "kits"] {
        let payload = format!(
            r#"{{"connections":11,"customer":{{"email":"a@x.io","org":"X"}},"domains":["x.io"],"env":"prod","expires_at":2000000000,"issued_at":1,"kid":"prod-1","lid":"l","product":"{product}","starts_at":1,"v":1}}"#
        );
        assert_eq!(check(&sign_bytes(payload.as_bytes(), &PROD_SEED), Product::One), Err(Error::Malformed), "{product}");
    }
}

#[test]
fn an_expired_licence_still_verifies_so_grace_can_be_computed() {
    let licence = verified(&dated(one(11), NOW - 400 * DAY, NOW - 100 * DAY));
    assert_eq!(status(Product::One, &[licence], NOW).state(), State::Expired);
}

#[test]
fn grace_boundaries() {
    let licence = [verified(&dated(one(20), NOW - 365 * DAY, NOW))];
    let at = |t: u64| status(Product::One, &licence, t);
    assert_eq!(at(NOW - 1).term, Term::Expiring { days: 1 });
    assert_eq!(at(NOW).term, Term::Grace { days_left: 14 });
    assert_eq!(at(NOW + 13 * DAY).term, Term::Grace { days_left: 1 });
    assert_eq!(at(NOW + 14 * DAY - 1).term, Term::Grace { days_left: 1 });
    assert_eq!(at(NOW + 14 * DAY).term, Term::Expired);
    assert_eq!(at(NOW + 14 * DAY - 1).limit, 20);
    assert_eq!(at(NOW + 14 * DAY).limit, 10);
    let short = [verified(&Licence { grace_days: 0, ..dated(one(20), NOW - 365 * DAY, NOW) })];
    assert_eq!(status(Product::One, &short, NOW).term, Term::Expired);
}

#[test]
fn reminders() {
    let one = [verified(&dated(one(20), NOW - 365 * DAY, NOW))];
    let one_at = |days: u64| status(Product::One, &one, NOW - days * DAY);
    assert_eq!(one_at(61).term, Term::Licensed);
    assert_eq!(one_at(61).reminder_stage(), None);
    assert_eq!((one_at(60).term, one_at(60).reminder_stage()), (Term::Expiring { days: 60 }, Some(60)));
    assert_eq!(one_at(31).reminder_stage(), Some(60));
    assert_eq!(one_at(30).reminder_stage(), Some(30));
    assert_eq!(one_at(8).reminder_stage(), Some(30));
    assert_eq!(one_at(7).reminder_stage(), Some(7));
    assert_eq!(one_at(1).reminder_stage(), Some(7));
}

#[test]
fn a_renewal_starting_at_the_old_expiry_never_drops_to_free() {
    // The year ends at NOW; the renewal (more connections) starts there and is installed early.
    let old = verified(&dated(one(20), NOW - 365 * DAY, NOW));
    let renewal = verified(&Licence { lid: "lic_one_2".into(), ..dated(one(30), NOW, NOW + 365 * DAY) });
    let both = [old, renewal];
    let at = |t: u64| status(Product::One, &both, t);
    // Before the old one ends: the old connections, and no reminder (the term runs on through the renewal).
    assert_eq!((at(NOW - 10 * DAY).term, at(NOW - 10 * DAY).limit), (Term::Licensed, 20));
    assert_eq!(at(NOW - 10 * DAY).state(), State::Licensed);
    // From the old expiry on: the renewal, never grace or free.
    for t in [NOW - 1, NOW, NOW + 1, NOW + 20 * DAY] {
        assert!(at(t).is_licensed(), "{t}");
        assert_eq!(at(t).limit, if t < NOW { 20 } else { 30 }, "{t}");
    }
    assert_eq!((at(NOW).term, at(NOW).limit), (Term::Licensed, 30));
    assert_eq!(at(NOW + 305 * DAY).term, Term::Expiring { days: 60 });
}

#[test]
fn an_overlapping_renewal_takes_over_when_it_starts() {
    let old = verified(&dated(one(20), NOW - 300 * DAY, NOW + 65 * DAY));
    let renewal = verified(&Licence { lid: "lic_one_2".into(), ..dated(one(50), NOW - DAY, NOW + 365 * DAY) });
    // Order installed does not matter.
    for licences in [[old.clone(), renewal.clone()], [renewal.clone(), old.clone()]] {
        let now = status(Product::One, &licences, NOW);
        assert_eq!((now.term, now.limit, now.state()), (Term::Licensed, 50, State::Licensed));
    }
    // Before the renewal starts, the old one applies (and is not expiring: the renewal follows).
    let before = status(Product::One, &[old, renewal], NOW - 2 * DAY);
    assert_eq!((before.term, before.limit), (Term::Licensed, 20));
}

#[test]
fn a_gap_between_licences() {
    // The old one ends at NOW; the next starts 30 days later, after the 14 days of grace.
    let old = verified(&dated(one(20), NOW - 365 * DAY, NOW));
    let late = verified(&Licence { lid: "lic_one_2".into(), ..dated(one(20), NOW + 30 * DAY, NOW + 395 * DAY) });
    let both = [old, late];
    let at = |t: u64| status(Product::One, &both, t);
    assert_eq!(at(NOW - DAY).term, Term::Expiring { days: 1 });
    assert_eq!(at(NOW + DAY).term, Term::Grace { days_left: 13 });
    assert_eq!((at(NOW + 20 * DAY).term, at(NOW + 20 * DAY).limit), (Term::Expired, 10));
    assert_eq!((at(NOW + 30 * DAY).term, at(NOW + 30 * DAY).limit), (Term::Licensed, 20));
    // A renewal starting within the grace closes the gap: grace runs as licensed and leads into it.
    let old = verified(&dated(one(20), NOW - 365 * DAY, NOW));
    let in_grace = verified(&Licence { lid: "lic_one_3".into(), ..dated(one(20), NOW + 10 * DAY, NOW + 375 * DAY) });
    let closed = [old, in_grace];
    assert_eq!(status(Product::One, &closed, NOW + 5 * DAY).term, Term::Licensed);
    assert_eq!(status(Product::One, &closed, NOW - 30 * DAY).reminder_stage(), None);
}

#[test]
fn status_and_limit_table() {
    let one33 = verified(&one(33));
    let one11 = verified(&one(11));
    let future = verified(&Licence { starts_at: NOW + DAY, ..one(33) });
    let expired = verified(&dated(one(33), NOW - 400 * DAY, NOW - 15 * DAY));
    let grace = verified(&dated(one(33), NOW - 400 * DAY, NOW - DAY));

    let table: Vec<Row<'_>> = vec![
        (&[], State::Free, 10),
        (std::slice::from_ref(&one33), State::Licensed, 33),
        (std::slice::from_ref(&one11), State::Licensed, 11),
        (std::slice::from_ref(&future), State::Free, 10),
        (std::slice::from_ref(&grace), State::Grace { days_left: 13 }, 33),
        (std::slice::from_ref(&expired), State::Expired, 10),
    ];
    for (i, (licences, state, limit)) in table.into_iter().enumerate() {
        let status = status(Product::One, licences, NOW);
        assert_eq!(status.state(), state, "row {i}");
        assert_eq!(status.limit, limit, "row {i}");
    }
}

/// (licences, state, limit)
type Row<'a> = (&'a [Verified], State, u32);

#[test]
fn the_limit_admits_connections_below_it() {
    let free = status(Product::One, &[], NOW);
    assert!(free.admits(0) && free.admits(9));
    assert!(!free.admits(10) && !free.admits(11));
    let licensed = status(Product::One, &[verified(&one(33))], NOW);
    assert!(licensed.admits(32) && !licensed.admits(33));
    // Past grace the free rule applies again.
    let expired = status(Product::One, &[verified(&dated(one(33), NOW - 400 * DAY, NOW - 15 * DAY))], NOW);
    assert!(expired.admits(9) && !expired.admits(10));
}
