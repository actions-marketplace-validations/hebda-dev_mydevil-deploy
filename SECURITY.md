# Security policy

This project (the GitHub Action and the `mydevil-deploy` command-line tool) handles SSH private keys and deploys
code to production servers, so security reports are taken seriously.

## Supported versions

Before 1.0, only the latest `0.x` release receives security fixes; from 1.0 on, the latest release of the current
major version. Pin the action to a full commit SHA and the CLI to an exact version (`npx --yes
mydevil-deploy@<version>`), and update both when a new release is published. Security fixes are listed under
**Security** in the [changelog](CHANGELOG.md).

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

In scope: the code in this repository — the action (`action.yml`, `src/`), the CLI and its npm package
(`bin/`, `src/`, `schema/`, `data/`), the CI files that `mydevil-deploy init` writes, and the repository's
workflows.

Out of scope: MyDevil.net's own infrastructure and services (report those to MyDevil.net), and
vulnerabilities in your own application or workflow configuration that do not stem from this action.
