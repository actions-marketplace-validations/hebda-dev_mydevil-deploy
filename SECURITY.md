# Security policy

This action handles SSH private keys and deploys code to production servers, so security reports are
taken seriously.

## Supported versions

Only the latest release of the current major version (`v1`) receives security fixes. Pin the action to
a full commit SHA and update it when a new release is published.

## Reporting a vulnerability

**Please do not report vulnerabilities in public issues, discussions or pull requests.**

Report them privately through GitHub: open the repository's **Security** tab and choose
**Report a vulnerability**. Include:

- a description of the issue and its impact,
- the affected version (tag or commit SHA),
- steps to reproduce or a proof of concept,
- any suggested fix, if you have one.

You will get an acknowledgement, and the fix will be coordinated with you before public disclosure.
Credit is given in the release notes unless you prefer to stay anonymous.

## Scope

In scope: the code in this repository — the action itself (`action.yml`, `src/`) and its workflows.

Out of scope: MyDevil.net's own infrastructure and services (report those to MyDevil.net), and
vulnerabilities in your own application or workflow configuration that do not stem from this action.
