"""Native folder selection in a separate process, without browser file uploads."""
import json
import tkinter as tk
from tkinter import filedialog


def choose_folder():
    root = tk.Tk()
    root.withdraw()
    root.attributes('-topmost', True)
    try:
        return filedialog.askdirectory(parent=root, title='選擇本機 Git 專案', mustexist=True) or None
    finally:
        root.destroy()


if __name__ == '__main__':
    print(json.dumps(choose_folder(), ensure_ascii=True))
