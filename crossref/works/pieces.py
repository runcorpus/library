"""Small bridge to python3-libtorrent 2.x. Only expose verified files to Bun."""

from pathlib import Path
import sys
import time

import libtorrent as lt


def stream(manifest, start, end):
    info = lt.torrent_info(manifest)
    if str(info.info_hash()) != "b5ee0e102689b3e67023dd024694c0f5f124646f":
        raise ValueError("Wrong Crossref release")
    files = info.files()
    # The last manifest entry (a.py) is not data and is never executed.
    if files.num_files() != 35909 or not 0 <= start < end <= 35908:
        raise ValueError("Invalid file range")

    session = lt.session({
        "enable_upnp": False, "enable_natpmp": False, "enable_lsd": False,
        "enable_incoming_tcp": False, "enable_incoming_utp": False,
        "choking_algorithm": 0, "unchoke_slots_limit": 0,
        # A temporarily complete window otherwise disconnects the seeds
        # while Bun is still indexing it. The next file needs them again.
        "close_redundant_connections": False,
    })
    params = lt.add_torrent_params()
    params.ti = info
    params.save_path = str(Path.cwd())
    params.flags |= lt.torrent_flags.sequential_download
    size = info.piece_length()
    first = files.file_offset(start) // size
    last = (files.file_offset(end - 1) + files.file_size(end - 1) - 1) // size
    # Piece boundaries can straddle files. Bound read-ahead to 64 MiB.
    window = 32
    wanted = min(first + window, last + 1)
    params.piece_priorities = [4 if first <= p < wanted else 0 for p in range(info.num_pieces())]
    handle = session.add_torrent(params)
    for index in range(start, end):
        offset = files.file_offset(index)
        stop = (offset + files.file_size(index) - 1) // size + 1
        limit = min(last + 1, max(stop, offset // size + window))
        for piece in range(wanted, limit):
            handle.piece_priority(piece, 4)
        wanted = limit
        deadline = time.monotonic() + 300
        while not all(handle.have_piece(p) for p in range(offset // size, stop)):
            error = handle.status().errc
            if error.value():
                raise OSError(error.message())
            if time.monotonic() >= deadline:
                raise TimeoutError(f"Stalled downloading file {index}")
            session.pop_alerts()
            time.sleep(0.1)
        path = Path(files.file_path(index))
        if path.stat().st_size != files.file_size(index):
            raise ValueError(f"Wrong size for {path}")
        print(path, flush=True)
        if sys.stdin.readline() != "next\n":
            return
        path.unlink()


if __name__ == "__main__":
    stream(sys.argv[1], int(sys.argv[2]), int(sys.argv[3]))
