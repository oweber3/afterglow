"""Optional noncommercial StemgenRT experiments. No network during playback."""

import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".venv"
RELEASES = {
    "harmo": ("e0666b8b36289b00f3f43ab5ababab449771d518", 16441156,
              "655cfa2154bf4412d435bd11cc2f6558d747ab6c235df449c4bd6dc04e290fbd"),
    "independent": ("0.7.0", 31946241, "0a49388dd2a47986ab9a161c8764c22853b4d601c188ac052eb530f076d513c7"),
    "balanced": ("0.9.0", 32081599, "220530ec87c7209bfcabef603163a07e4c450b64c49f5ce67d03b8b360d8f5f3"),
}


def weights(name, download=False):
    version, size, digest = RELEASES[name]
    path = CACHE / f"{name}.onnx"
    if download and not path.exists():
        from urllib.request import urlopen
        url = f"https://github.com/sweetspotsoundsystem/StemgenRT-5.8/releases/download/v{version}/{path.name}"
        if name == "harmo":
            url = f"https://huggingface.co/VoVanPhuc/HarmoChrono/resolve/{version}/sep_base_48k/model_int8.onnx"
        with urlopen(url, timeout=60) as response:
            data = response.read(size + 1)
    else:
        data = path.read_bytes()
    if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Incorrect weights for {name}")
    if download and not path.exists():
        with path.open("xb") as file:
            file.write(data)
    return data


def vocal_graph():
    """Keep only the independent vocals specialist and recurrent states, in RAM."""
    import onnx
    from onnx.utils import Extractor

    model = onnx.load_model_from_string(weights("independent"))
    graph = model.graph
    node = next(n for n in graph.node if "separated_chunk" in n.output)
    vocal = node.input[2]
    graph.value_info.append(onnx.helper.make_tensor_value_info(
        vocal, onnx.TensorProto.FLOAT, [1, 1, 2, 128]))
    inputs = [i.name for i in graph.input if i.name.startswith("vocals_")]
    sub = Extractor(model).extract_model(
        ["audio_chunk", *inputs], [vocal, *("next_" + i for i in inputs)])
    return sub.SerializeToString()


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--specialist", action="store_true", help="Fetch only the live model")
    args = parser.parse_args()
    print("Axel Delafosse / StemgenRT and VoVanPhuc / HarmoChrono - noncommercial research only")
    for name in (("independent",) if args.specialist else RELEASES):
        print(name, len(weights(name, download=True)), "verified bytes")
