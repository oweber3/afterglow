// The numbers the room was rendered with. Written by tools/vinyl_room.py; don't edit.
// Metres, z up, the wall at y = 0 and the desk at z = 0; safe and lyrics in plate pixels.
export const SCENES = {
  "landscape": {
    "width": 5040,
    "height": 2700,
    "safe": [
      600,
      270,
      3840,
      2160
    ],
    "camera": {
      "cx": 0,
      "cy": -1.65,
      "cz": 0.665,
      "S": 3630,
      "X0": 2520.0,
      "Y0": 16.59999999999991
    },
    "sleeve": [
      [
        -0.5515,
        -0.4355141737834727,
        0.3315683034476908
      ],
      [
        -0.23650000000000002,
        -0.4355141737834727,
        0.3315683034476908
      ],
      [
        -0.23650000000000002,
        -0.452,
        0.017
      ],
      [
        -0.5515,
        -0.452,
        0.017
      ]
    ],
    "record": {
      "center": [
        0.054,
        -0.28800000000000003,
        0.07565
      ],
      "radius": 0.15,
      "labelRadius": 0.05,
      "spindleRadius": 0.0036
    },
    "pile": {
      "center": [
        0.514,
        -0.269,
        0.0035
      ],
      "size": 0.315,
      "thickness": 0.0035,
      "rotationDeg": 5
    },
    "lyrics": [
      792,
      443,
      1728,
      540
    ]
  },
  "portrait": {
    "width": 2592,
    "height": 3840,
    "safe": [
      216,
      0,
      2160,
      3840
    ],
    "camera": {
      "cx": 0,
      "cy": -2.03,
      "cz": 0.45,
      "S": 5500,
      "X0": 1296.0,
      "Y0": 777.5881773399014
    },
    "sleeve": [
      [
        -0.3105,
        -0.28551417378347266,
        0.3315683034476908
      ],
      [
        0.004500000000000004,
        -0.28551417378347266,
        0.3315683034476908
      ],
      [
        0.004500000000000004,
        -0.302,
        0.017
      ],
      [
        -0.3105,
        -0.302,
        0.017
      ]
    ],
    "record": {
      "center": [
        -0.042,
        -0.621,
        0.07565
      ],
      "radius": 0.15,
      "labelRadius": 0.05,
      "spindleRadius": 0.0036
    },
    "pile": {
      "center": [
        0.017,
        -0.971,
        0.0035
      ],
      "size": 0.315,
      "thickness": 0.0035,
      "rotationDeg": 5
    },
    "lyrics": [
      367,
      307,
      1858,
      922
    ]
  }
};
