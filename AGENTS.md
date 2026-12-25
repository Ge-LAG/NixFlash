# NixFlash

Read [CONTRIBUTING.md](CONTRIBUTING.md), [Vision.md](Vision.md) and [ROADMAP.md](ROADMAP.md) first. The product vision is a proposal until accepted by the owner. Never infer approval from this file.

The block below applies when the local maintainer kit is installed. On a public checkout without that kit, read [the work list](docs/TRAVAUX.md) and run `python scripts/verifier_plan.py`. Never reconstruct private files or run a second initialization over existing state.

Use synthetic data and disposable virtual disks. No physical device writes, elevated desktop process or production credentials in tests. Report simulation, build, read-back and physical boot as separate results. Keep the public tree free of private tools and machine-specific information.

<!-- METHOD:START -->
## Development method

This project follows `.method/START.md` (METHOD V9). Run `python .method/tools/method.py next` and act on it. Talk to the PO in French. Do not copy the method into this file.
<!-- METHOD:END -->
