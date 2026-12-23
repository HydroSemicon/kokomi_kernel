"""Build the continuous textbook; editable source is under textbook/."""
from pathlib import Path
import runpy

if __name__ == '__main__':
    runpy.run_path(str(Path(__file__).parent / 'textbook' / 'build.py'), run_name='__main__')