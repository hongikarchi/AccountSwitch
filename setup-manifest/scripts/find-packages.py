import sys
import importlib.metadata as metadata
for name in sys.argv[1:]:
    try:
        metadata.distribution(name)
    except Exception:
        continue
    print('Name: ' + name)
