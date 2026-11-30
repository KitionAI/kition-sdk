# Security Policy

## Supported Versions

| Version | Security updates |
| --- | --- |
| Latest published{{#desktop}} desktop{{/desktop}} release | Supported |
| Current `main` branch | Supported |
| Older{{#desktop}} desktop{{/desktop}} releases | Not supported |

## Reporting a Vulnerability

Do not open a public issue for a suspected vulnerability.

Use [GitHub private vulnerability reporting](https://github.com/{{github}}/security/advisories/new)
for this repository. If that option is unavailable, email `support@kition.ai` with:

- the affected {{#desktop}}version and operating system{{/desktop}}{{^desktop}}package and version{{/desktop}};
- a concise description of the impact;
- reproduction steps or a proof of concept;
- any suggested mitigation.

Do not include real user data, access tokens, API keys,{{#desktop}} signing keys,{{/desktop}} or credentials in a report.

The maintainers will acknowledge a complete report, investigate it, and coordinate disclosure
after a fix or mitigation is available. Please allow time to investigate before publishing
details or sharing a proof of concept publicly.
{{#desktop}}

Reports about the Rust runtime (`crates/`), the desktop shell, or a kit go through the same
private channels.
{{/desktop}}
