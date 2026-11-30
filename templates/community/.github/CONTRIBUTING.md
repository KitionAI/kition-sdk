# Contributing to {{title}}

{{description}}

Thank you for contributing; every change keeps the checks green.

## Scope

| Path | Contents |
| --- | --- |
{{scopeRows}}

## Local setup

Use {{toolchain}}.

```sh
{{build}}
```

{{#setupNotes}}
{{setupNotes}}

{{/setupNotes}}
Before you open a pull request, run the check; it must exit 0:

```sh
{{check}}
```

{{#kitCi}}
The full checks and tests run on GitHub, in the kit's CI run, for your pull request too
(`.github/workflows/ci.yml`: fmt, clippy, `cargo test --workspace`{{#xtask}}, `cargo xtask ci`{{/xtask}} and the
editor's tests); it must pass before the pull request merges.

{{/kitCi}}
{{#repoCi}}
The full checks and tests run on GitHub, in the repository's CI run (`.github/workflows/ci.yml`),
for your pull request too; it must pass before the pull request merges.

{{/repoCi}}

## Rules

{{#quality}}
[docs/quality.md](docs/quality.md) is the testing reference{{#kit}}, and
[docs/development.md](docs/development.md) has the layout and the rules of this repository{{/kit}};
they apply to people and to coding agents alike. The rules that most often matter:

{{#catalogue}}
- **Tests are the spec.** The feature catalogue (`features.yaml`) and each case's `intent` say how
  this repository must behave. A new feature adds an entry to `features.yaml` and at least one
  gating test; a bug fix starts with a failing case under `cases/regressions/issue-<n>/`.
{{/catalogue}}
{{^catalogue}}
- **Tests are the spec.** A new feature comes with a test; a bug fix starts with a failing test.
{{/catalogue}}
{{#kitCases}}
- **Expected results are protected.** Never change files under `cases/**/expected/`, or the
  `expected`, `tolerance`, `reference`, `input` or `steps` of an existing case, to make a test
  pass, and never weaken a test. Only a maintainer approves an expected-result change.
{{/kitCases}}
{{^kitCases}}
- **Expected results are protected.** Never change an expected result{{#catalogue}}, or the `expected`,
  `input` or `steps` of an existing case,{{/catalogue}} to make a test pass, and never weaken a test.
  Only a maintainer approves an expected-result change.
{{/kitCases}}
- **No compatibility layers**: no aliases, old names, old file suffixes, migrations, or readers
  for old formats.
{{/quality}}
- **English** for code, comments, docs, and commit messages.
{{#rules}}
{{rules}}
{{/rules}}

## Pull requests

1. Open an issue first for a new feature or a change to {{#kit}}a command, the file format, or
   `kit.json`{{/kit}}{{^kit}}a public interface{{/kit}}, so the shape is agreed before the work.
2. Keep a pull request to one change. {{#quality}}Add or update a case or test with it.{{/quality}}{{^quality}}Add
   or update a test with it where one applies.{{/quality}}
3. Run the check above; it must exit 0.{{#changelog}} Add an entry to `CHANGELOG.md` under
   **Unreleased**.{{/changelog}}
{{#hasWeb}}
4. For a visual change, add screenshots.
{{/hasWeb}}

By contributing you agree that your contribution is licensed under the
[Apache License 2.0](LICENSE).{{#licenseNote}} {{licenseNote}}{{/licenseNote}} Follow the [Code of Conduct](.github/CODE_OF_CONDUCT.md), and report security
problems privately as the [security policy](.github/SECURITY.md) says.
