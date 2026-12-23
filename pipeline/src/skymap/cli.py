"""Command line entry point: fetch, build, report, layout and export."""

import argparse
import importlib
import sys

# A module is imported only when its command runs. It provides run(args), and add_arguments(parser) if the
# command has options.
COMMANDS = {
    "fetch": ("skymap.fetch", "download the raw tables from DBLP"),
    "build": ("skymap.build", "turn the raw tables into papers, stars and editions"),
    "report": ("skymap.report", "describe the built tables in data/build/report.md"),
    "layout": ("skymap.layout", "place every star on the sphere"),
    "export": ("skymap.export", "write the files the web page reads"),
}


def main(argv: list[str] | None = None) -> None:
    argv = sys.argv[1:] if argv is None else argv
    parser = argparse.ArgumentParser(prog="skymap", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name, (module_name, help_text) in COMMANDS.items():
        command = commands.add_parser(name, help=help_text)
        if argv[:1] == [name]:
            module = importlib.import_module(module_name)
            if hasattr(module, "add_arguments"):
                module.add_arguments(command)
            command.set_defaults(run=module.run)
    args = parser.parse_args(argv)
    args.run(args)
