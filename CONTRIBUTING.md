# Contributing

Thank you for looking at the Open Embroidery Format.

## Comments on the specification

The specification is a working draft (0.1). Comments, questions and
implementation reports are welcome: open an issue. Useful ones say which
section they are about (for example "§5.5 Packed programs"), what you tried,
and what the text left unclear.

To register an extension namespace, open an issue with the namespace, its
owner and a short public description of the data
([Appendix B](./spec/SPEC.md#appendix-b-extension-registry)).

## Implementations

If you add OEF support to a program or library, open an issue with a link:
we keep a list of implementations, and files from other writers are the best
tests the reference reader can have.

## Pull requests

This repository is a mirror. The format is developed in ThreadReady's own
repository (`packages/oef`) and exported here, so a pull request here is
applied there by a maintainer and arrives back with the next export. Small
fixes to wording, examples and the Python reader are the easiest to take.

By contributing you agree that your contribution is licensed as the file it
changes: CC BY 4.0 for the specification (`spec/`), Apache 2.0 for everything
else.

## Running the tests

```bash
npm install
npm run build
npm test
npm run typecheck
cd rust && cargo test
```

Some tests also use `python3`, `zip` and `unzip` when they are installed, to
check interoperability, and skip those checks when they are not.
