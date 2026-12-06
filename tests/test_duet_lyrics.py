import re

import pytest

from afterglow import protocol
from afterglow.lyrics import LyricsResult, _cache_read, _cache_write, _result_text, is_censored_text, parse_lrc
from afterglow.lyrics_amll import parse_ttml


def ttml(lines):
    return f'''<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
      <head><metadata>
        <ttm:agent type="person" xml:id="v1"/><ttm:agent type="person" xml:id="v2"/>
        <ttm:agent type="person" xml:id="v3"/><ttm:agent type="group" xml:id="together"/>
      </metadata></head><body dur="32s"><div>{lines}</div></body></tt>'''


@pytest.mark.parametrize(("agents", "expected", "duet"), [
    (("v2", "v1", "v1"), [1, 2, 2], True),
    (("together", "v2", "v1", "v1", "v3"), [0, 1, 2, 2, 0], True),
    (("v1", "v1000", "v2"), [1, 0, 2], False),
    (("v2", "v2"), [None, None], None),
    ((None, None), [None, None], None),
])
def test_singer_roles_and_duet_threshold(agents, expected, duet):
    paragraphs = []
    for index, agent in enumerate(agents):
        start = 3 + index * 4
        attr = f' ttm:agent="{agent}"' if agent else ""
        paragraphs.append(f'<p begin="{start}s" end="{start + 2}s"{attr}>Pocketful of copper snow</p>')
    # First heard is determined by timing, independent of declaration and document order.
    lines = parse_ttml(ttml("".join(reversed(paragraphs))))
    assert [line.get("singer") for line in lines if line["text"]] == expected
    assert all("singer" not in line for line in lines if not line["text"])
    message = LyricsResult(status="synced", lines=lines, source="amll").to_message("duet-track")
    if duet is None:
        assert "duet" not in message
    else:
        assert message["duet"] is duet


@pytest.mark.parametrize(("first", "last"), [("(silver", "****)"), ("silver", "****")])
def test_backing_vocals_keep_their_timing_without_changing_the_main_line(first, last, tmp_path):
    source = ttml(f'''
      <p begin="3s" end="5s" ttm:agent="v1"><span begin="3s" end="5s">Copper snow</span></p>
      <p begin="8s" end="10s" ttm:agent="v2">
        <span begin="8s" end="8.7s">Tinsmith</span> <span begin="8.7s" end="10s">moon</span>
        <span ttm:role="x-bg" begin="9s" end="15s">
          <span begin="9s" end="9.5s">{first}</span> <span begin="10s" end="15s">{last}</span>
          <span ttm:role="x-translation" xml:lang="en">Background translation</span>
        </span>
        <span ttm:role="x-translation" xml:lang="en">Made-up translation</span>
      </p>
      <p begin="17s" end="20s" ttm:agent="v2"><span begin="17s" end="20s">Glass snow</span></p>''')
    without_bg = re.sub(r'<span ttm:role="x-bg".*?\n        </span>', "", source, flags=re.S)
    expected_bg = {"text": "silver ****", "start_ms": 9000, "end_ms": 15000, "words": [
        {"text": "silver", "start_ms": 9000, "end_ms": 9500},
        {"text": "****", "start_ms": 10000, "end_ms": 15000},
    ]}
    lines = parse_ttml(source)
    assert lines[1]["bg"] == expected_bg
    assert lines[1]["singer"] == 2
    assert lines[1]["translation"] == "Made-up translation"
    assert lines[1]["sung_end_ms"] == 10000
    assert lines[2] == {"text": "", "start_ms": 11000, "end_ms": 17000}
    assert [{k: v for k, v in line.items() if k != "bg"} for line in lines] == parse_ttml(without_bg)

    result = LyricsResult(status="synced", lines=lines, word_synced=True, source="amll")
    assert is_censored_text(expected_bg["text"])
    assert not is_censored_text(_result_text(result))
    _cache_write(tmp_path, "duet-key", result, 100)
    cached = _cache_read(tmp_path, "duet-key", 101)
    assert cached is not None and cached.current
    assert cached.result.to_message("duet-track") == result.to_message("duet-track")
    assert cached.result.to_message("duet-track")["lines"][1]["bg"] == expected_bg


def test_protocol_serializes_optional_singers_and_backing_vocals():
    bg = {"text": "snow", "start_ms": 200, "end_ms": 500, "words": [
        {"text": "snow", "start_ms": 200, "end_ms": 500},
    ]}
    lines = [protocol.LyricLine(0, 100, "Copper", singer=1),
             protocol.LyricLine(100, 600, "Silver", singer=2, bg=bg),
             protocol.LyricLine(600, 900, "Glass", singer=2),
             protocol.LyricLine(900, 1000, "Snow", singer=0)]
    message = protocol.lyrics_msg(protocol.Lyrics("duet-track", "synced", lines, source="amll"))
    assert message["duet"] is True
    assert message["lines"][1] == {"start_ms": 100, "end_ms": 600, "text": "Silver", "singer": 2, "bg": bg}
    assert message["lines"][-1]["singer"] == 0
    assert "bg" not in message["lines"][0]


def test_lrc_has_no_singer_or_backing_vocal_fields():
    lines = parse_lrc("[00:01.00]Copper snow\n[00:05.00]Silver snow")
    message = LyricsResult(status="synced", source="lrclib", lines=lines).to_message("solo-track")
    assert "duet" not in message
    assert all("singer" not in line and "bg" not in line for line in message["lines"])


def test_engine_passes_singer_and_backing_vocals_to_views():
    from afterglow.engine import _to_line

    bg = {"text": "oh oh", "start_ms": 1200, "end_ms": 1800,
          "words": [{"text": "oh", "start_ms": 1200, "end_ms": 1500}, {"text": "oh", "start_ms": 1500, "end_ms": 1800}]}
    line = _to_line({"start_ms": 1000, "end_ms": 2000, "text": "paper boats at noon", "singer": 2, "bg": bg}).to_dict()
    assert line["singer"] == 2
    assert line["bg"] == bg
    plain = _to_line({"start_ms": 0, "end_ms": 900, "text": "plain line"}).to_dict()
    assert "singer" not in plain and "bg" not in plain
    junk = _to_line({"start_ms": 0, "end_ms": 900, "text": "x", "singer": 7, "bg": {"text": "y"}}).to_dict()
    assert "singer" not in junk and "bg" not in junk
