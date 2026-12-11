"""Screen photo pairs for high-overlap crops or re-encodings of one capture."""

from itertools import combinations

import numpy as np
from PIL import Image, ImageOps
from skimage.feature import SIFT, match_descriptors
from skimage.measure import ransac
from skimage.transform import AffineTransform, SimilarityTransform, warp


def capture_features(path):
    with Image.open(path) as photo:
        image = ImageOps.exif_transpose(photo).convert("L")
    image.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
    detail = np.asarray(image)
    image.thumbnail((900, 900), Image.Resampling.LANCZOS)
    if min(image.size) < 32:
        return np.asarray(image, dtype=float) / 255, np.empty((0, 2)), None, detail
    pixels = np.asarray(image, dtype=float) / 255
    features = SIFT()
    try:
        features.detect_and_extract(pixels)
    except RuntimeError as error:
        if "SIFT found no features" not in str(error):
            raise
        return pixels, np.empty((0, 2)), None, detail
    return pixels, features.keypoints[:, ::-1], features.descriptors, detail


def region_correlations(a, b, transform, max_gray_error=None, min_overlap=.35):
    prediction = warp(a, transform.inverse, output_shape=b.shape, cval=np.nan)
    overlap = np.isfinite(prediction)
    if overlap.mean() < min_overlap:
        return []
    if max_gray_error is not None and np.percentile(np.abs(b[overlap] - prediction[overlap]), 95) > max_gray_error:
        return []
    regions = []
    for rows in np.array_split(np.arange(b.shape[0]), 3):
        for columns in np.array_split(np.arange(b.shape[1]), 3):
            section = np.ix_(rows, columns)
            projected = prediction[section]
            overlap = np.isfinite(projected)
            if overlap.mean() < 0.10:
                continue
            values, expected = b[section][overlap], projected[overlap]
            if values.std() < 0.02 or expected.std() < 0.02:
                continue
            regions.append(float(np.corrcoef(values, expected)[0, 1]))
    return regions


def capture_transform(src, dst, training, held, model, min_samples):
    transform, _ = ransac((src[training], dst[training]), model,
                          min_samples=min_samples, residual_threshold=1.4,
                          max_trials=400, rng=603)
    if transform is not None and np.mean(transform.residuals(src[held], dst[held]) <= 1.4) >= 0.90:
        return transform
    return None


def small_crop_in_composite(crop, composite, detail_crop, detail_composite, similarity):
    footprint = np.linalg.det(similarity.params[:2, :2]) * crop.size / composite.size
    if footprint >= .35:
        return False

    def detail_to_features(pixels, detail):
        x = pixels.shape[1] / detail.shape[1]
        y = pixels.shape[0] / detail.shape[0]
        return np.array([[x, 0, (x - 1) / 2], [0, y, (y - 1) / 2], [0, 0, 1]])

    # Work back into the tighter crop at higher resolution. The composite may
    # have several unrelated panels outside the shared capture.
    matrix = (np.linalg.inv(detail_to_features(crop, detail_crop)) @
              np.linalg.inv(similarity.params) @ detail_to_features(composite, detail_composite))
    # A crop that retained its original sampling may shift by a fractional pixel
    # in the feature fit. Snap only when the full crop agrees with an integer
    # translation to within one pixel, to avoid blurring the pixel comparison.
    width, height = detail_crop.shape[1], detail_crop.shape[0]
    corners = np.array([[0, 0], [width, 0], [width, height], [0, height]])
    projected = AffineTransform(matrix=np.linalg.inv(matrix))(corners)
    translation = np.rint(matrix[:2, 2])
    if np.linalg.norm(projected - (corners - translation), axis=1).max() <= 1:
        matrix = np.eye(3)
        matrix[:2, 2] = translation
    regions = region_correlations(detail_composite / 255, detail_crop / 255,
                                  AffineTransform(matrix=matrix), max_gray_error=.045, min_overlap=.85)
    return len(regions) >= 6 and min(regions) >= .94 and np.median(regions) >= .985


def same_capture(first, second):
    a, a_points, a_desc, a_detail = first
    b, b_points, b_desc, b_detail = second
    if a_desc is None or b_desc is None:
        return False
    matches = match_descriptors(a_desc, b_desc, cross_check=True, max_ratio=0.7)
    if len(matches) < 80:
        return False
    src, dst = a_points[matches[:, 0]], b_points[matches[:, 1]]
    training = np.random.default_rng(603).permutation(len(src))[: len(src) // 2]
    held = np.setdiff1d(np.arange(len(src)), training)
    similarity = capture_transform(src, dst, training, held, SimilarityTransform, 2)
    if similarity is not None:
        regions = region_correlations(a, b, similarity)
        if len(regions) >= 6 and min(regions) >= 0.94:
            return True
        if small_crop_in_composite(a, b, a_detail, b_detail, similarity):
            return True

    # Report and listing crops can stretch the axes differently. Keep the
    # fallback narrow and require closer agreement of the actual gray pixels.
    affine = capture_transform(src, dst, training, held, AffineTransform, 3)
    if affine is None:
        return False
    linear = affine.params[:2, :2]
    maximum, minimum = np.linalg.svd(linear, compute_uv=False)
    if np.linalg.det(linear) <= 0 or maximum > 1.12 * minimum:
        return False
    regions = region_correlations(a, b, affine, max_gray_error=0.04)
    return len(regions) >= 6 and min(regions) >= 0.98


def check_capture_pairs(paths):
    features = {role: capture_features(path) for role, path in paths.items()}
    for first, second in combinations(features, 2):
        # Inspect both frames because the tighter crop may dominate only one.
        if same_capture(features[first], features[second]) or same_capture(features[second], features[first]):
            raise ValueError(f"The {first} and {second} photographs appear to share one capture. "
                             "Supply a separately taken photo with a changed viewpoint.")
