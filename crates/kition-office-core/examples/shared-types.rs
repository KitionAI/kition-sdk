//! Prints the shared types document, the definitions of every shared type a Kition document
//! stores (`KitModel` M31): `cargo run -p kition-office-core --example shared-types >
//! schemas/shared-types.json`. The test `stored::definition_tests` fails while the committed file
//! is not what this prints.

fn main() {
    print!("{}", kition_kdm::conformance::shared_types_document(kition_office_core::stored::shared_type_definitions()));
}
