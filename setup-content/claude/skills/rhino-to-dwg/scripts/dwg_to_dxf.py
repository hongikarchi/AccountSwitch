"""Convert a DWG to a new DXF for plot_dwg.py using the project's local ACadSharp library."""
import argparse
import sys
from pathlib import Path

sys.dont_write_bytecode = True   # before the local imports below: no __pycache__ in the skill folder
from export_dwg import clr, to_dxf  # noqa: E402
from office import local  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("dwg", type=Path)
    parser.add_argument("dxf", type=Path)
    args = parser.parse_args()
    if args.dwg.suffix.lower() != ".dwg" or not args.dwg.is_file():
        parser.error("give an existing .dwg file")
    if args.dxf.suffix.lower() != ".dxf" or args.dxf.exists():
        parser.error("give a new .dxf file")
    to_dxf(clr(local(args.project, keys=("acadsharp",))["acadsharp"]), args.dwg, args.dxf)


if __name__ == "__main__":
    main()
