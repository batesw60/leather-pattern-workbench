# Leather Pattern Workbench v1.0.0

A local browser workbench for drafting leather patterns in millimetres. Open a dimensioned DXF or an existing Workbench project, draft a piece, or trace a photograph for inspection. The Python launcher serves the interface on your own computer.

## Start on Windows

Use 64-bit Python 3.11. Open PowerShell in the extracted Workbench folder.

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:WORKBENCH_PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
.\START-WORKBENCH.cmd --check
.\START-WORKBENCH.cmd
```

Use `--no-open` to print the local address without opening a browser. Stop the server with Ctrl+C. For direct Python launch, use `python -B serve-workbench.py --check` and `python -B serve-workbench.py --open` with the configured interpreter.

Optional automatic scale detection needs `requirements-automatic-scale.txt`. The manual scale workflow is available with the base dependencies. [Offline setup](OFFLINE-STARTUP.md)

## Start a pattern

1. Open the local page and choose an import or draft workflow. Use an owned or otherwise authorized pattern. The application includes no example from another maker.
2. Check the material and reference scale. Print a reference page at Actual size or 100% and measure both axes against a physical ruler before relying on it.
3. Review every outline, opening, and join. Photo-derived output remains marked for inspection. Use independent measurements and paper fit checks before any physical cut.
4. Save your project locally and preserve the original source separately.

For a keyboard-operated image check, focus the explorer's keyboard area, move the inspection point, and read the coordinate and contrast status on screen. If a tool refuses a mark, correct the input and try again. A refused mark should leave the geometry unchanged.

## Printable references

- [Manual US Letter photo reference](paper-control-20261204/leather-photo-reference.pdf)
- [US Letter automatic scale card](automatic-photo-scale-20261207/print-scale-card.pdf)
- [A3 automatic scale card](automatic-photo-scale-20261207/print-scale-card-a3.pdf)

The calibration pages use standard PDF fonts by name. The [notices](THIRD-PARTY-NOTICES.md) identify the marker source and external dependencies.

## License

Original project code and documentation are released under the [MIT License](LICENSE). The marker and dependency notices have their own terms. Version 1.0.0 is the public snapshot.
