# Set up and check an offline Workbench

Install the listed packages into a dedicated Python 3.11 environment before taking the Workbench offline. On a connected Windows machine you may also download wheels for a compatible Windows x64 Python 3.11 installation, then transfer the wheels separately.

```powershell
py -3.11 -m pip download --only-binary=:all: -r requirements.txt -d wheels
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --no-index --find-links wheels -r requirements.txt
$env:WORKBENCH_PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
.\START-WORKBENCH.cmd --check
.\START-WORKBENCH.cmd --no-open
```

Use the optional requirements file in both package commands if you need automatic detection on the disconnected machine. Keep downloaded wheels and virtual environments beside your installation. The Workbench serves on loopback.

For a smoke check, open the printed local URL, load an original or synthetic pattern, and confirm the main editor appears. Try a valid measurement and one invalid value. A refused mark should leave the displayed outline and holes intact. Save any test output in a disposable folder. A browser smoke check covers the digital workflow. Physical scale still depends on the print, ruler and material.
