# Third-party notices

The original application and calibration-page layout are part of the v1 release. The two automatic scale cards contain six AprilTag 36h11 marker patterns from the OpenCV predefined dictionary. The AprilTag notice is preserved in [LICENSES/AprilTag-BSD-2-Clause.txt](LICENSES/AprilTag-BSD-2-Clause.txt). The OpenCV 4.11 license is preserved in [LICENSES/OpenCV-Apache-2.0.txt](LICENSES/OpenCV-Apache-2.0.txt). See the [AprilTag project](https://github.com/AprilRobotics/apriltag), [OpenCV 4.11 predefined dictionary](https://github.com/opencv/opencv/blob/4.11.0/modules/objdetect/src/aruco/apriltag/predefined_dictionaries_apriltag.hpp), and [OpenCV license](https://opencv.org/license/).

The three printable PDFs preserve the calibration vectors and original label content. They use the PDF standard Helvetica and Helvetica-Bold font names, with no embedded font programs.

Python dependencies are supplied by their upstream distributions and keep those licenses. The release includes requirements files without bundling Python packages or wheels.

- [ezdxf](https://pypi.org/project/ezdxf/), [NumPy](https://pypi.org/project/numpy/), [SciPy](https://pypi.org/project/scipy/), [Shapely](https://pypi.org/project/shapely/)
- [Pillow](https://pypi.org/project/Pillow/), [fontTools](https://pypi.org/project/fonttools/), [pyparsing](https://pypi.org/project/pyparsing/), [typing-extensions](https://pypi.org/project/typing-extensions/)
- [defusedxml](https://pypi.org/project/defusedxml/), [scikit-image](https://pypi.org/project/scikit-image/), [OpenCV contrib headless](https://pypi.org/project/opencv-contrib-python-headless/) for optional automatic scale detection
