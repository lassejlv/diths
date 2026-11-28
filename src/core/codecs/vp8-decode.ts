/**
 * WebP lossy (VP8 key frame) decoding: a port of image-webp 0.2.4 (vp8.rs, vp8_arithmetic_decoder.rs,
 * loop_filter.rs, transform.rs and yuv.rs), the decoder behind dith v0.8.1's image crate. Its quirks
 * are kept because they reach the pixels: the whole frame is loop-filtered after reconstruction, the
 * IDCT runs on every block with a coefficient, and chroma is upsampled with image-webp's own
 * (9a + 3b + 3c + d + 8) / 16 interpolation (not libwebp's two-step rounding) before its integer
 * YUV->RGB conversion.
 *
 * The boolean decoder loads bytes as needed and, like image-webp, tolerates reading exactly one
 * zero byte past the end of a partition; anything further is an error.
 */

import { DithError } from "../errors.ts";

function bad(reason: string): never {
  throw new DithError(
    "INVALID_ARGUMENT",
    "invalid argument 'input': not a valid WebP (" + reason + ")",
    "Pass PNG, JPEG, GIF, WebP, BMP or TIFF bytes, or RGBA pixels.",
  );
}

// prettier-ignore
const BPRED_PROBS = Uint8Array.of(
  231, 120, 48, 89, 115, 113, 120, 152, 112, 152, 179, 64, 126, 170, 118, 46, 70, 95,
  175, 69, 143, 80, 85, 82, 72, 155, 103, 56, 58, 10, 171, 218, 189, 17, 13, 152,
  144, 71, 10, 38, 171, 213, 144, 34, 26, 114, 26, 17, 163, 44, 195, 21, 10, 173,
  121, 24, 80, 195, 26, 62, 44, 64, 85, 170, 46, 55, 19, 136, 160, 33, 206, 71,
  63, 20, 8, 114, 114, 208, 12, 9, 226, 81, 40, 11, 96, 182, 84, 29, 16, 36,
  134, 183, 89, 137, 98, 101, 106, 165, 148, 72, 187, 100, 130, 157, 111, 32, 75, 80,
  66, 102, 167, 99, 74, 62, 40, 234, 128, 41, 53, 9, 178, 241, 141, 26, 8, 107,
  104, 79, 12, 27, 217, 255, 87, 17, 7, 74, 43, 26, 146, 73, 166, 49, 23, 157,
  65, 38, 105, 160, 51, 52, 31, 115, 128, 87, 68, 71, 44, 114, 51, 15, 186, 23,
  47, 41, 14, 110, 182, 183, 21, 17, 194, 66, 45, 25, 102, 197, 189, 23, 18, 22,
  88, 88, 147, 150, 42, 46, 45, 196, 205, 43, 97, 183, 117, 85, 38, 35, 179, 61,
  39, 53, 200, 87, 26, 21, 43, 232, 171, 56, 34, 51, 104, 114, 102, 29, 93, 77,
  107, 54, 32, 26, 51, 1, 81, 43, 31, 39, 28, 85, 171, 58, 165, 90, 98, 64,
  34, 22, 116, 206, 23, 34, 43, 166, 73, 68, 25, 106, 22, 64, 171, 36, 225, 114,
  34, 19, 21, 102, 132, 188, 16, 76, 124, 62, 18, 78, 95, 85, 57, 50, 48, 51,
  193, 101, 35, 159, 215, 111, 89, 46, 111, 60, 148, 31, 172, 219, 228, 21, 18, 111,
  112, 113, 77, 85, 179, 255, 38, 120, 114, 40, 42, 1, 196, 245, 209, 10, 25, 109,
  100, 80, 8, 43, 154, 1, 51, 26, 71, 88, 43, 29, 140, 166, 213, 37, 43, 154,
  61, 63, 30, 155, 67, 45, 68, 1, 209, 142, 78, 78, 16, 255, 128, 34, 197, 171,
  41, 40, 5, 102, 211, 183, 4, 1, 221, 51, 50, 17, 168, 209, 192, 23, 25, 82,
  125, 98, 42, 88, 104, 85, 117, 175, 82, 95, 84, 53, 89, 128, 100, 113, 101, 45,
  75, 79, 123, 47, 51, 128, 81, 171, 1, 57, 17, 5, 71, 102, 57, 53, 41, 49,
  115, 21, 2, 10, 102, 255, 166, 23, 6, 38, 33, 13, 121, 57, 73, 26, 1, 85,
  41, 10, 67, 138, 77, 110, 90, 47, 114, 101, 29, 16, 10, 85, 128, 101, 196, 26,
  57, 18, 10, 102, 102, 213, 34, 20, 43, 117, 20, 15, 36, 163, 128, 68, 1, 26,
  138, 31, 36, 171, 27, 166, 38, 44, 229, 67, 87, 58, 169, 82, 115, 26, 59, 179,
  63, 59, 90, 180, 59, 166, 93, 73, 154, 40, 40, 21, 116, 143, 209, 34, 39, 175,
  57, 46, 22, 24, 128, 1, 54, 17, 37, 47, 15, 16, 183, 34, 223, 49, 45, 183,
  46, 17, 33, 183, 6, 98, 15, 32, 183, 65, 32, 73, 115, 28, 128, 23, 128, 205,
  40, 3, 9, 115, 51, 192, 18, 6, 223, 87, 37, 9, 115, 59, 77, 64, 21, 47,
  104, 55, 44, 218, 9, 54, 53, 130, 226, 64, 90, 70, 205, 40, 41, 23, 26, 57,
  54, 57, 112, 184, 5, 41, 38, 166, 213, 30, 34, 26, 133, 152, 116, 10, 32, 134,
  75, 32, 12, 51, 192, 255, 160, 43, 51, 39, 19, 53, 221, 26, 114, 32, 73, 255,
  31, 9, 65, 234, 2, 15, 1, 118, 73, 88, 31, 35, 67, 102, 85, 55, 186, 85,
  56, 21, 23, 111, 59, 205, 45, 37, 192, 55, 38, 70, 124, 73, 102, 1, 34, 98,
  102, 61, 71, 37, 34, 53, 31, 243, 192, 69, 60, 71, 38, 73, 119, 28, 222, 37,
  68, 45, 128, 34, 1, 47, 11, 245, 171, 62, 17, 19, 70, 146, 85, 55, 62, 70,
  75, 15, 9, 9, 64, 255, 184, 119, 16, 37, 43, 37, 154, 100, 163, 85, 160, 1,
  63, 9, 92, 136, 28, 64, 32, 201, 85, 86, 6, 28, 5, 64, 255, 25, 248, 1,
  56, 8, 17, 132, 137, 255, 55, 116, 128, 58, 15, 20, 82, 135, 57, 26, 121, 40,
  164, 50, 31, 137, 154, 133, 25, 35, 218, 51, 103, 44, 131, 131, 123, 31, 6, 158,
  86, 40, 64, 135, 148, 224, 45, 183, 128, 22, 26, 17, 131, 240, 154, 14, 1, 209,
  83, 12, 13, 54, 192, 255, 68, 47, 28, 45, 16, 21, 91, 64, 222, 7, 1, 197,
  56, 21, 39, 155, 60, 138, 23, 102, 213, 85, 26, 85, 85, 128, 128, 32, 146, 171,
  18, 11, 7, 63, 144, 171, 4, 4, 246, 35, 27, 10, 146, 174, 171, 12, 26, 128,
  190, 80, 35, 99, 180, 80, 126, 54, 45, 85, 126, 47, 87, 176, 51, 41, 20, 32,
  101, 75, 128, 139, 118, 146, 116, 128, 85, 56, 41, 15, 176, 236, 85, 37, 9, 62,
  146, 36, 19, 30, 171, 255, 97, 27, 20, 71, 30, 17, 119, 118, 255, 17, 18, 138,
  101, 38, 60, 138, 55, 70, 43, 26, 142, 138, 45, 61, 62, 219, 1, 81, 188, 64,
  32, 41, 20, 117, 151, 142, 20, 21, 163, 112, 19, 12, 61, 195, 128, 48, 4, 24,
);
// prettier-ignore
const COEFF_UPDATE_PROBS = Uint8Array.of(
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 176, 246, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  223, 241, 252, 255, 255, 255, 255, 255, 255, 255, 255, 249, 253, 253, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 244, 252, 255, 255, 255, 255, 255, 255, 255, 255, 234, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  253, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 246, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  239, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 248, 254, 255, 255, 255, 255, 255, 255, 255, 255, 251, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  251, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 254, 253, 255, 254, 255, 255, 255, 255, 255, 255, 250, 255, 254, 255, 254, 255, 255, 255, 255, 255, 255,
  254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  217, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 225, 252, 241, 253, 255, 255, 254, 255, 255, 255, 255,
  234, 250, 241, 250, 253, 255, 253, 254, 255, 255, 255, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  223, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255, 238, 253, 254, 254, 255, 255, 255, 255, 255, 255, 255,
  255, 248, 254, 255, 255, 255, 255, 255, 255, 255, 255, 249, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 253, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  247, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255, 252, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  253, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 254, 253, 255, 255, 255, 255, 255, 255, 255, 255, 250, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  186, 251, 250, 255, 255, 255, 255, 255, 255, 255, 255, 234, 251, 244, 254, 255, 255, 255, 255, 255, 255, 255,
  251, 251, 243, 253, 254, 255, 254, 255, 255, 255, 255, 255, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  236, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255, 251, 253, 253, 254, 254, 255, 255, 255, 255, 255, 255,
  255, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255, 254, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  254, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  248, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 250, 254, 252, 254, 255, 255, 255, 255, 255, 255, 255,
  248, 254, 249, 253, 255, 255, 255, 255, 255, 255, 255, 255, 253, 253, 255, 255, 255, 255, 255, 255, 255, 255,
  246, 253, 253, 255, 255, 255, 255, 255, 255, 255, 255, 252, 254, 251, 254, 254, 255, 255, 255, 255, 255, 255,
  255, 254, 252, 255, 255, 255, 255, 255, 255, 255, 255, 248, 254, 253, 255, 255, 255, 255, 255, 255, 255, 255,
  253, 255, 254, 254, 255, 255, 255, 255, 255, 255, 255, 255, 251, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  245, 251, 254, 255, 255, 255, 255, 255, 255, 255, 255, 253, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 251, 253, 255, 255, 255, 255, 255, 255, 255, 255, 252, 253, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 252, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  249, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 254, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 253, 255, 255, 255, 255, 255, 255, 255, 255, 250, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
  254, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255,
);
// prettier-ignore
const COEFF_PROBS = Uint8Array.of(
  128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128,
  128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 253, 136, 254, 255, 228, 219, 128, 128, 128, 128, 128,
  189, 129, 242, 255, 227, 213, 255, 219, 128, 128, 128, 106, 126, 227, 252, 214, 209, 255, 255, 128, 128, 128,
  1, 98, 248, 255, 236, 226, 255, 255, 128, 128, 128, 181, 133, 238, 254, 221, 234, 255, 154, 128, 128, 128,
  78, 134, 202, 247, 198, 180, 255, 219, 128, 128, 128, 1, 185, 249, 255, 243, 255, 128, 128, 128, 128, 128,
  184, 150, 247, 255, 236, 224, 128, 128, 128, 128, 128, 77, 110, 216, 255, 236, 230, 128, 128, 128, 128, 128,
  1, 101, 251, 255, 241, 255, 128, 128, 128, 128, 128, 170, 139, 241, 252, 236, 209, 255, 255, 128, 128, 128,
  37, 116, 196, 243, 228, 255, 255, 255, 128, 128, 128, 1, 204, 254, 255, 245, 255, 128, 128, 128, 128, 128,
  207, 160, 250, 255, 238, 128, 128, 128, 128, 128, 128, 102, 103, 231, 255, 211, 171, 128, 128, 128, 128, 128,
  1, 152, 252, 255, 240, 255, 128, 128, 128, 128, 128, 177, 135, 243, 255, 234, 225, 128, 128, 128, 128, 128,
  80, 129, 211, 255, 194, 224, 128, 128, 128, 128, 128, 1, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128,
  246, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128, 255, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128,
  198, 35, 237, 223, 193, 187, 162, 160, 145, 155, 62, 131, 45, 198, 221, 172, 176, 220, 157, 252, 221, 1,
  68, 47, 146, 208, 149, 167, 221, 162, 255, 223, 128, 1, 149, 241, 255, 221, 224, 255, 255, 128, 128, 128,
  184, 141, 234, 253, 222, 220, 255, 199, 128, 128, 128, 81, 99, 181, 242, 176, 190, 249, 202, 255, 255, 128,
  1, 129, 232, 253, 214, 197, 242, 196, 255, 255, 128, 99, 121, 210, 250, 201, 198, 255, 202, 128, 128, 128,
  23, 91, 163, 242, 170, 187, 247, 210, 255, 255, 128, 1, 200, 246, 255, 234, 255, 128, 128, 128, 128, 128,
  109, 178, 241, 255, 231, 245, 255, 255, 128, 128, 128, 44, 130, 201, 253, 205, 192, 255, 255, 128, 128, 128,
  1, 132, 239, 251, 219, 209, 255, 165, 128, 128, 128, 94, 136, 225, 251, 218, 190, 255, 255, 128, 128, 128,
  22, 100, 174, 245, 186, 161, 255, 199, 128, 128, 128, 1, 182, 249, 255, 232, 235, 128, 128, 128, 128, 128,
  124, 143, 241, 255, 227, 234, 128, 128, 128, 128, 128, 35, 77, 181, 251, 193, 211, 255, 205, 128, 128, 128,
  1, 157, 247, 255, 236, 231, 255, 255, 128, 128, 128, 121, 141, 235, 255, 225, 227, 255, 255, 128, 128, 128,
  45, 99, 188, 251, 195, 217, 255, 224, 128, 128, 128, 1, 1, 251, 255, 213, 255, 128, 128, 128, 128, 128,
  203, 1, 248, 255, 255, 128, 128, 128, 128, 128, 128, 137, 1, 177, 255, 224, 255, 128, 128, 128, 128, 128,
  253, 9, 248, 251, 207, 208, 255, 192, 128, 128, 128, 175, 13, 224, 243, 193, 185, 249, 198, 255, 255, 128,
  73, 17, 171, 221, 161, 179, 236, 167, 255, 234, 128, 1, 95, 247, 253, 212, 183, 255, 255, 128, 128, 128,
  239, 90, 244, 250, 211, 209, 255, 255, 128, 128, 128, 155, 77, 195, 248, 188, 195, 255, 255, 128, 128, 128,
  1, 24, 239, 251, 218, 219, 255, 205, 128, 128, 128, 201, 51, 219, 255, 196, 186, 128, 128, 128, 128, 128,
  69, 46, 190, 239, 201, 218, 255, 228, 128, 128, 128, 1, 191, 251, 255, 255, 128, 128, 128, 128, 128, 128,
  223, 165, 249, 255, 213, 255, 128, 128, 128, 128, 128, 141, 124, 248, 255, 255, 128, 128, 128, 128, 128, 128,
  1, 16, 248, 255, 255, 128, 128, 128, 128, 128, 128, 190, 36, 230, 255, 236, 255, 128, 128, 128, 128, 128,
  149, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128, 1, 226, 255, 128, 128, 128, 128, 128, 128, 128, 128,
  247, 192, 255, 128, 128, 128, 128, 128, 128, 128, 128, 240, 128, 255, 128, 128, 128, 128, 128, 128, 128, 128,
  1, 134, 252, 255, 255, 128, 128, 128, 128, 128, 128, 213, 62, 250, 255, 255, 128, 128, 128, 128, 128, 128,
  55, 93, 255, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128,
  128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128,
  202, 24, 213, 235, 186, 191, 220, 160, 240, 175, 255, 126, 38, 182, 232, 169, 184, 228, 174, 255, 187, 128,
  61, 46, 138, 219, 151, 178, 240, 170, 255, 216, 128, 1, 112, 230, 250, 199, 191, 247, 159, 255, 255, 128,
  166, 109, 228, 252, 211, 215, 255, 174, 128, 128, 128, 39, 77, 162, 232, 172, 180, 245, 178, 255, 255, 128,
  1, 52, 220, 246, 198, 199, 249, 220, 255, 255, 128, 124, 74, 191, 243, 183, 193, 250, 221, 255, 255, 128,
  24, 71, 130, 219, 154, 170, 243, 182, 255, 255, 128, 1, 182, 225, 249, 219, 240, 255, 224, 128, 128, 128,
  149, 150, 226, 252, 216, 205, 255, 171, 128, 128, 128, 28, 108, 170, 242, 183, 194, 254, 223, 255, 255, 128,
  1, 81, 230, 252, 204, 203, 255, 192, 128, 128, 128, 123, 102, 209, 247, 188, 196, 255, 233, 128, 128, 128,
  20, 95, 153, 243, 164, 173, 255, 203, 128, 128, 128, 1, 222, 248, 255, 216, 213, 128, 128, 128, 128, 128,
  168, 175, 246, 252, 235, 205, 255, 255, 128, 128, 128, 47, 116, 215, 255, 211, 212, 255, 255, 128, 128, 128,
  1, 121, 236, 253, 212, 214, 255, 255, 128, 128, 128, 141, 84, 213, 252, 201, 202, 255, 219, 128, 128, 128,
  42, 80, 160, 240, 162, 185, 255, 205, 128, 128, 128, 1, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128,
  244, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128, 238, 1, 255, 128, 128, 128, 128, 128, 128, 128, 128,
);
// prettier-ignore
const DC_QUANT = Int16Array.of(
  4, 5, 6, 7, 8, 9, 10, 10, 11, 12, 13, 14, 15, 16, 17, 17,
  18, 19, 20, 20, 21, 21, 22, 22, 23, 23, 24, 25, 25, 26, 27, 28,
  29, 30, 31, 32, 33, 34, 35, 36, 37, 37, 38, 39, 40, 41, 42, 43,
  44, 45, 46, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58,
  59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74,
  75, 76, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89,
  91, 93, 95, 96, 98, 100, 101, 102, 104, 106, 108, 110, 112, 114, 116, 118,
  122, 124, 126, 128, 130, 132, 134, 136, 138, 140, 143, 145, 148, 151, 154, 157,
);
// prettier-ignore
const AC_QUANT = Int16Array.of(
  4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
  20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35,
  36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51,
  52, 53, 54, 55, 56, 57, 58, 60, 62, 64, 66, 68, 70, 72, 74, 76,
  78, 80, 82, 84, 86, 88, 90, 92, 94, 96, 98, 100, 102, 104, 106, 108,
  110, 112, 114, 116, 119, 122, 125, 128, 131, 134, 137, 140, 143, 146, 149, 152,
  155, 158, 161, 164, 167, 170, 173, 177, 181, 185, 189, 193, 197, 201, 205, 209,
  213, 217, 221, 225, 229, 234, 239, 245, 249, 254, 259, 264, 269, 274, 279, 284,
);

const COEFF_BANDS = Uint8Array.of(0, 1, 2, 3, 6, 4, 5, 6, 6, 6, 6, 6, 6, 6, 6, 7);
const ZIGZAG = Uint8Array.of(0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15);
const DCT_CAT_BASE = Uint8Array.of(5, 7, 11, 19, 35, 67);
const PROB_DCT_CAT = [
  Uint8Array.of(159),
  Uint8Array.of(165, 145),
  Uint8Array.of(173, 148, 140),
  Uint8Array.of(176, 155, 140, 135),
  Uint8Array.of(180, 157, 141, 134, 130),
  Uint8Array.of(254, 254, 243, 230, 196, 177, 153, 140, 133, 130, 129),
];

// Trees as RFC 6386 writes them: a positive entry is the index of the next node pair, any other
// entry is minus a leaf value. Luma modes: DC 0, V 1, H 2, TM 3, B 4; sub-block modes: DC 0, TM 1,
// VE 2, HE 3, LD 4, RD 5, VR 6, VL 7, HD 8, HU 9.
const YMODE_TREE = Int8Array.of(-4, 2, 4, 6, -0, -1, -2, -3);
const YMODE_PROBS = Uint8Array.of(145, 156, 163, 128);
const BPRED_TREE = Int8Array.of(-0, 2, -1, 4, -2, 6, 8, 12, -3, 10, -5, -6, -4, 14, -7, 16, -8, -9);
const UV_TREE = Int8Array.of(-0, 2, -1, 4, -2, -3);
const UV_PROBS = Uint8Array.of(142, 114, 183);
const SEGMENT_TREE = Int8Array.of(2, 4, -0, -1, -2, -3);
/** Luma mode to the sub-block mode its context propagates as (DC, V, H, TM to DC, VE, HE, TM). */
const LUMA_TO_INTRA = Uint8Array.of(0, 2, 3, 1);
const B_PRED = 4;

/** Left shift that brings a range of 1..255 back to 128..255. */
const NORM = new Uint8Array(256);
for (let r = 1; r < 256; r++) NORM[r] = Math.clz32(r) - 24;
const POW2 = new Float64Array(32);
for (let i = 0; i < 32; i++) POW2[i] = 2 ** i;
const MASK64 = (1n << 64n) - 1n;
const SAFE = 2n ** 53n;

/**
 * The VP8 boolean decoder (RFC 6386 section 7) over one partition, with image-webp's exact state: a
 * u64 value refilled with big-endian 4-byte words, then the partition's last 1 to 3 bytes one at a
 * time, then one zero byte. A valid stream keeps the value below 2^39, so it lives in a double; a
 * corrupt one can push it past 2^53, and then it is carried as a BigInt wrapping at 2^64 the way
 * Rust's u64 wraps, so corrupt files decode (or fail) exactly as they do in image-webp.
 */
class BoolDecoder {
  buf: Uint8Array;
  pos: number;
  /** End of the whole 4-byte words. */
  words: number;
  end: number;
  value = 0;
  /** The value while it is 2^53 or more, else null. */
  big: bigint | null = null;
  range = 255;
  bits = -8;
  pastEnd = false;

  constructor(buf: Uint8Array, start: number, end: number) {
    this.buf = buf;
    this.pos = start;
    this.end = end;
    this.words = start + ((end - start) & ~3);
  }

  setBig(v: bigint): void {
    if (v < SAFE) {
      this.big = null;
      this.value = Number(v);
    } else {
      this.big = v;
    }
  }

  shiftIn(n: number, data: number): void {
    if (this.big === null && this.value < (n === 32 ? 2097152 : 35184372088832))
      this.value = this.value * (n === 32 ? 4294967296 : 256) + data;
    else this.setBig((((this.big ?? BigInt(this.value)) << BigInt(n)) | BigInt(data)) & MASK64);
    this.bits += n;
  }

  load(): void {
    const p = this.pos;
    const b = this.buf;
    if (p < this.words) {
      this.pos = p + 4;
      this.shiftIn(32, ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0);
    } else if (p < this.end) {
      this.pos = p + 1;
      this.shiftIn(8, b[p]);
    } else if (!this.pastEnd) {
      this.pastEnd = true;
      this.shiftIn(8, 0);
    } else {
      bad("corrupt bitstream");
    }
  }

  readBool(prob: number): number {
    if (this.bits < 0) this.load();
    const range = this.range;
    const split = 1 + (((range - 1) * prob) >> 8);
    let bit = 0;
    let next = split;
    if (this.big === null) {
      const bigsplit = split * POW2[this.bits];
      if (this.value >= bigsplit) {
        this.value -= bigsplit;
        next = range - split;
        bit = 1;
      }
    } else {
      const bigsplit = BigInt(split) << BigInt(this.bits);
      if (this.big >= bigsplit) {
        this.setBig(this.big - bigsplit);
        next = range - split;
        bit = 1;
      }
    }
    const shift = NORM[next];
    this.range = next << shift;
    this.bits -= shift;
    return bit;
  }

  readLiteral(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | this.readBool(128);
    return v;
  }

  readOptionalSigned(n: number): number {
    if (this.readBool(128) === 0) return 0;
    const magnitude = this.readLiteral(n);
    return this.readBool(128) === 1 ? -magnitude : magnitude;
  }

  readTree(tree: Int8Array, probs: Uint8Array, offset: number): number {
    let i = 0;
    for (;;) {
      const t = tree[i + this.readBool(probs[offset + (i >> 1)])];
      if (t <= 0) return -t;
      i = t;
    }
  }
}

/** A decoded key frame: Y, U and V planes padded to whole macroblocks. */
export interface Vp8Frame {
  width: number;
  height: number;
  /** Macroblocks per row; the Y plane's stride is 16 times this, the chroma planes' 8 times. */
  mbw: number;
  ybuf: Uint8Array;
  ubuf: Uint8Array;
  vbuf: Uint8Array;
}

interface Segment {
  ydc: number;
  yac: number;
  y2dc: number;
  y2ac: number;
  uvdc: number;
  uvac: number;
  deltaValues: boolean;
  quantizerLevel: number;
  loopfilterLevel: number;
}

const dcQuant = (i: number): number => DC_QUANT[i < 0 ? 0 : i > 127 ? 127 : i];
const acQuant = (i: number): number => AC_QUANT[i < 0 ? 0 : i > 127 ? 127 : i];

const RESTART = new Error("restart on the exact path");
// prettier-ignore
const DCT_TREE = Int8Array.of(-11, 2, -0, 4, -1, 6, 8, 12, -2, 10, -3, -4, 14, 16, -5, -6, 18, 20, -7, -8, -9, -10);

/** Decode the VP8 bitstream in src[start, end) (a "VP8 " chunk's payload). */
export function decodeVp8(src: Uint8Array, start: number, end: number): Vp8Frame {
  try {
    return decodeFrame(src, start, end, false);
  } catch (e) {
    if (e !== RESTART) throw e;
    return decodeFrame(src, start, end, true);
  }
}

function decodeFrame(src: Uint8Array, start: number, end: number, exact: boolean): Vp8Frame {
  let pos = start;
  const need = (n: number): void => {
    if (pos + n > end) bad("unexpected end of VP8 data");
  };
  need(3);
  const tag = src[pos] | (src[pos + 1] << 8) | (src[pos + 2] << 16);
  pos += 3;
  if ((tag & 1) !== 0) bad("unsupported feature: non-keyframe frames");
  const firstPartitionSize = tag >>> 5;
  need(7);
  if (src[pos] !== 0x9d || src[pos + 1] !== 0x01 || src[pos + 2] !== 0x2a) bad("VP8 magic");
  const width = (src[pos + 3] | (src[pos + 4] << 8)) & 0x3fff;
  const height = (src[pos + 5] | (src[pos + 6] << 8)) & 0x3fff;
  pos += 7;
  const mbw = (width + 15) >> 4;
  const mbh = (height + 15) >> 4;
  const lumaW = mbw * 16;
  const chromaW = mbw * 8;
  const ybuf = new Uint8Array(lumaW * mbh * 16);
  const ubuf = new Uint8Array(chromaW * mbh * 8);
  const vbuf = new Uint8Array(chromaW * mbh * 8);

  need(firstPartitionSize);
  const b = new BoolDecoder(src, pos, pos + firstPartitionSize);
  pos += firstPartitionSize;

  if (b.readLiteral(1) !== 0) bad("VP8 color space");
  b.readLiteral(1);

  const segments: Segment[] = [];
  for (let i = 0; i < 4; i++)
    segments.push({ ydc: 0, yac: 0, y2dc: 0, y2ac: 0, uvdc: 0, uvac: 0, deltaValues: false, quantizerLevel: 0, loopfilterLevel: 0 });
  const segmentProbs = Uint8Array.of(255, 255, 255);
  const segmentsEnabled = b.readBool(128) === 1;
  let updateMap = false;
  if (segmentsEnabled) {
    updateMap = b.readBool(128) === 1;
    if (b.readBool(128) === 1) {
      const absolute = b.readBool(128) === 1;
      for (const s of segments) s.deltaValues = !absolute;
      for (const s of segments) s.quantizerLevel = (b.readOptionalSigned(7) << 24) >> 24;
      for (const s of segments) s.loopfilterLevel = (b.readOptionalSigned(6) << 24) >> 24;
    }
    if (updateMap) for (let i = 0; i < 3; i++) segmentProbs[i] = b.readBool(128) === 1 ? b.readLiteral(8) : 255;
  }

  const simpleFilter = b.readBool(128) === 1;
  const filterLevel = b.readLiteral(6);
  const sharpness = b.readLiteral(3);
  const lfAdjust = b.readBool(128) === 1;
  const refDelta = new Int32Array(4);
  const modeDelta = new Int32Array(4);
  if (lfAdjust && b.readBool(128) === 1) {
    for (let i = 0; i < 4; i++) refDelta[i] = b.readOptionalSigned(6);
    for (let i = 0; i < 4; i++) modeDelta[i] = b.readOptionalSigned(6);
  }
  const numPartitions = 1 << b.readLiteral(2);

  const partitions: BoolDecoder[] = [];
  if (numPartitions > 1) {
    need(3 * numPartitions - 3);
    let sizes = pos;
    pos += 3 * numPartitions - 3;
    for (let i = 0; i < numPartitions - 1; i++, sizes += 3) {
      const size = src[sizes] | (src[sizes + 1] << 8) | (src[sizes + 2] << 16);
      need(size);
      partitions.push(new BoolDecoder(src, pos, pos + size));
      pos += size;
    }
  }
  partitions.push(new BoolDecoder(src, pos, end));

  const yacAbs = b.readLiteral(7);
  const ydcDelta = b.readOptionalSigned(4);
  const y2dcDelta = b.readOptionalSigned(4);
  const y2acDelta = b.readOptionalSigned(4);
  const uvdcDelta = b.readOptionalSigned(4);
  const uvacDelta = b.readOptionalSigned(4);
  for (let i = 0; i < (segmentsEnabled ? 4 : 1); i++) {
    const s = segments[i];
    const base = segmentsEnabled ? (s.deltaValues ? s.quantizerLevel + yacAbs : s.quantizerLevel) : yacAbs;
    s.ydc = dcQuant(base + ydcDelta);
    s.yac = acQuant(base);
    s.y2dc = dcQuant(base + y2dcDelta) * 2;
    s.y2ac = Math.trunc((acQuant(base + y2acDelta) * 155) / 100);
    s.uvdc = dcQuant(base + uvdcDelta);
    s.uvac = acQuant(base + uvacDelta);
    if (s.y2ac < 8) s.y2ac = 8;
    if (s.uvdc > 132) s.uvdc = 132;
  }

  b.readLiteral(1);
  const probs = COEFF_PROBS.slice();
  for (let i = 0; i < probs.length; i++) if (b.readBool(COEFF_UPDATE_PROBS[i]) === 1) probs[i] = b.readLiteral(8);
  const probSkip = b.readLiteral(1) === 1 ? b.readLiteral(8) : -1;

  const topBorderY = new Uint8Array(width + 4 + 16).fill(127);
  const leftBorderY = new Uint8Array(17).fill(129);
  const topBorderU = new Uint8Array(8 * mbw).fill(127);
  const leftBorderU = new Uint8Array(9).fill(129);
  const topBorderV = new Uint8Array(8 * mbw).fill(127);
  const leftBorderV = new Uint8Array(9).fill(129);
  const topBpred = new Uint8Array(mbw * 4);
  const topNz = new Uint8Array(mbw * 9);
  const leftBpred = new Uint8Array(4);
  const leftNz = new Uint8Array(9);
  const bpred = new Uint8Array(16);
  const blocks = new Int32Array(384);
  const y2 = new Int32Array(16);
  // Working blocks clamp on store, as add_residue and TM prediction clamp to 0..255.
  const ws = new Uint8ClampedArray(21 * 17);
  const uws = new Uint8ClampedArray(81);
  const vws = new Uint8ClampedArray(81);
  // Blocks with a residue: the rest add zero, so add_residue is skipped for them.
  const coded = new Uint8Array(24);
  // Per macroblock for the loop filter: segment, luma mode, coefficients skipped, non-zero DCT.
  const mbSegment = new Uint8Array(mbw * mbh);
  const mbLuma = new Uint8Array(mbw * mbh);
  const mbSkipped = new Uint8Array(mbw * mbh);
  const mbNonZero = new Uint8Array(mbw * mbh);

  const readCoefficientsExact = (
    d: BoolDecoder,
    out: Int32Array,
    off: number,
    plane: number,
    ctx: number,
    dcq: number,
    acq: number,
  ): number => {
    let has = 0;
    let skip = false;
    for (let i = plane === 0 ? 1 : 0; i < 16; i++) {
      const p = ((plane * 8 + COEFF_BANDS[i]) * 3 + ctx) * 11;
      if (!skip && d.readBool(probs[p]) === 0) break;
      if (d.readBool(probs[p + 1]) === 0) {
        skip = true;
        has |= 1;
        ctx = 0;
        continue;
      }
      let abs: number;
      if (d.readBool(probs[p + 2]) === 0) {
        abs = 1;
      } else if (d.readBool(probs[p + 3]) === 0) {
        if (d.readBool(probs[p + 4]) === 0) abs = 2;
        else abs = d.readBool(probs[p + 5]) === 0 ? 3 : 4;
      } else {
        let cat: number;
        if (d.readBool(probs[p + 6]) === 0) cat = d.readBool(probs[p + 7]);
        else if (d.readBool(probs[p + 8]) === 0) cat = 2 + d.readBool(probs[p + 9]);
        else cat = 4 + d.readBool(probs[p + 10]);
        const catProbs = PROB_DCT_CAT[cat];
        let extra = 0;
        for (let k = 0; k < catProbs.length; k++) extra = extra + extra + d.readBool(catProbs[k]);
        abs = DCT_CAT_BASE[cat] + extra;
      }
      skip = false;
      ctx = abs === 1 ? 1 : 2;
      if (d.readBool(128) === 1) abs = -abs;
      const z = ZIGZAG[i];
      if (z > 0) {
        out[off + z] = abs * acq;
        has = 3;
      } else {
        out[off] = abs * dcq;
        has |= 1;
      }
    }
    return has;
  };
  // The token reader with the partition's decoder state in locals (BoolDecoder.readBool inlined).
  // A corrupt partition whose value would outgrow a double restarts the frame on the exact path.
  const readCoefficientsFast = (
    d: BoolDecoder,
    out: Int32Array,
    off: number,
    plane: number,
    ctx: number,
    dcq: number,
    acq: number,
  ): number => {
    const buf = d.buf;
    const words = d.words;
    let value = d.value;
    let range = d.range;
    let bits = d.bits;
    let pos = d.pos;
    let has = 0;
    let skip = false;
    let bit = 0;
    for (let i = plane === 0 ? 1 : 0; i < 16; i++) {
      const p = ((plane * 8 + COEFF_BANDS[i]) * 3 + ctx) * 11;
      let node = skip ? 2 : 0;
      let t: number;
      for (;;) {
        if (bits < 0) {
          if (pos < words && value < 2097152) {
            value = value * 4294967296 + (((buf[pos] << 24) | (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3]) >>> 0);
            pos += 4;
            bits += 32;
          } else {
            d.value = value;
            d.bits = bits;
            d.pos = pos;
            d.load();
            if (d.big !== null) throw RESTART;
            value = d.value;
            bits = d.bits;
            pos = d.pos;
          }
        }
        const split = 1 + (((range - 1) * probs[p + (node >> 1)]) >> 8);
        const bigsplit = split * POW2[bits];
        if (value >= bigsplit) {
          value -= bigsplit;
          range -= split;
          bit = 1;
        } else {
          range = split;
          bit = 0;
        }
        const shift = NORM[range];
        range <<= shift;
        bits -= shift;
        t = DCT_TREE[node + bit];
        if (t <= 0) break;
        node = t;
      }
      const token = -t;
      if (token === 11) break;
      if (token === 0) {
        skip = true;
        has |= 1;
        ctx = 0;
        continue;
      }
      let abs = token;
      if (token > 4) {
        const cat = token - 5;
        const catProbs = PROB_DCT_CAT[cat];
        let extra = 0;
        for (let k = 0; k < catProbs.length; k++) {
          if (bits < 0) {
            if (pos < words && value < 2097152) {
              value = value * 4294967296 + (((buf[pos] << 24) | (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3]) >>> 0);
              pos += 4;
              bits += 32;
            } else {
              d.value = value;
              d.bits = bits;
              d.pos = pos;
              d.load();
              if (d.big !== null) throw RESTART;
              value = d.value;
              bits = d.bits;
              pos = d.pos;
            }
          }
          const split = 1 + (((range - 1) * catProbs[k]) >> 8);
          const bigsplit = split * POW2[bits];
          if (value >= bigsplit) {
            value -= bigsplit;
            range -= split;
            bit = 1;
          } else {
            range = split;
            bit = 0;
          }
          const shift = NORM[range];
          range <<= shift;
          bits -= shift;
          extra = extra + extra + bit;
        }
        abs = DCT_CAT_BASE[cat] + extra;
      }
      skip = false;
      ctx = abs === 1 ? 1 : 2;
      if (bits < 0) {
        if (pos < words && value < 2097152) {
          value = value * 4294967296 + (((buf[pos] << 24) | (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3]) >>> 0);
          pos += 4;
          bits += 32;
        } else {
          d.value = value;
          d.bits = bits;
          d.pos = pos;
          d.load();
          if (d.big !== null) throw RESTART;
          value = d.value;
          bits = d.bits;
          pos = d.pos;
        }
      }
      const split = 1 + ((range - 1) >> 1);
      const bigsplit = split * POW2[bits];
      if (value >= bigsplit) {
        value -= bigsplit;
        range -= split;
        abs = -abs;
      } else {
        range = split;
      }
      const shift = NORM[range];
      range <<= shift;
      bits -= shift;
      const z = ZIGZAG[i];
      if (z > 0) {
        out[off + z] = abs * acq;
        has = 3;
      } else {
        out[off] = abs * dcq;
        has |= 1;
      }
    }
    d.value = value;
    d.range = range;
    d.bits = bits;
    d.pos = pos;
    return has;
  };
  const readCoefficients = exact ? readCoefficientsExact : readCoefficientsFast;

  for (let mby = 0; mby < mbh; mby++) {
    const part = partitions[mby % numPartitions];
    leftBpred.fill(0);
    leftNz.fill(0);
    for (let mbx = 0; mbx < mbw; mbx++) {
      const segment = segmentsEnabled && updateMap ? b.readTree(SEGMENT_TREE, segmentProbs, 0) : 0;
      const skipped = probSkip >= 0 ? b.readBool(probSkip) : 0;
      const luma = b.readTree(YMODE_TREE, YMODE_PROBS, 0);
      if (luma === B_PRED) {
        for (let y = 0; y < 4; y++) {
          for (let x = 0; x < 4; x++) {
            const mode = b.readTree(BPRED_TREE, BPRED_PROBS, (topBpred[mbx * 4 + x] * 10 + leftBpred[y]) * 9);
            bpred[x + y * 4] = mode;
            topBpred[mbx * 4 + x] = mode;
            leftBpred[y] = mode;
          }
        }
      } else {
        const mode = LUMA_TO_INTRA[luma];
        for (let i = 0; i < 4; i++) {
          topBpred[mbx * 4 + i] = mode;
          leftBpred[i] = mode;
        }
      }
      const chroma = b.readTree(UV_TREE, UV_PROBS, 0);

      blocks.fill(0);
      coded.fill(0);
      let nonZero = 0;
      const tn = mbx * 9;
      if (skipped === 0) {
        const s = segments[segment];
        let plane = 3;
        if (luma !== B_PRED) {
          y2.fill(0);
          const n = readCoefficients(part, y2, 0, 1, topNz[tn] + leftNz[0], s.y2dc, s.y2ac) & 1;
          leftNz[0] = n;
          topNz[tn] = n;
          iwht4x4(y2);
          for (let k = 0; k < 16; k++) blocks[16 * k] = y2[k];
          plane = 0;
        }
        for (let y = 0; y < 4; y++) {
          let left = leftNz[y + 1];
          for (let x = 0; x < 4; x++) {
            const off = (x + y * 4) * 16;
            const r = readCoefficients(part, blocks, off, plane, topNz[tn + x + 1] + left, s.ydc, s.yac);
            const n = r & 1;
            if (blocks[off] !== 0 || n === 1) {
              nonZero = 1;
              coded[x + y * 4] = 1;
              if (r & 2) idct4x4(blocks, off);
              else idctDc(blocks, off);
            }
            left = n;
            topNz[tn + x + 1] = n;
          }
          leftNz[y + 1] = left;
        }
        for (let j = 5; j <= 7; j += 2) {
          for (let y = 0; y < 2; y++) {
            let left = leftNz[y + j];
            for (let x = 0; x < 2; x++) {
              const off = (x + y * 2 + (j === 5 ? 16 : 20)) * 16;
              const r = readCoefficients(part, blocks, off, 2, topNz[tn + x + j] + left, s.uvdc, s.uvac);
              const n = r & 1;
              if (blocks[off] !== 0 || n === 1) {
                nonZero = 1;
                coded[off >> 4] = 1;
                if (r & 2) idct4x4(blocks, off);
                else idctDc(blocks, off);
              }
              left = n;
              topNz[tn + x + j] = n;
            }
            leftNz[y + j] = left;
          }
        }
      } else {
        if (luma !== B_PRED) {
          leftNz[0] = 0;
          topNz[tn] = 0;
        }
        for (let i = 1; i < 9; i++) {
          leftNz[i] = 0;
          topNz[tn + i] = 0;
        }
      }

      predictLuma(ws, mbx, mby, mbw, luma, bpred, blocks, coded, topBorderY, leftBorderY);
      for (let y = 0, o = mby * 16 * lumaW + mbx * 16; y < 16; y++, o += lumaW)
        for (let x = 0, w = (1 + y) * 21 + 1; x < 16; x++) ybuf[o + x] = ws[w + x];
      predictChroma(uws, mbx, mby, chroma, blocks, coded, 16, topBorderU, leftBorderU);
      predictChroma(vws, mbx, mby, chroma, blocks, coded, 20, topBorderV, leftBorderV);
      for (let y = 0, o = mby * 8 * chromaW + mbx * 8; y < 8; y++, o += chromaW) {
        for (let x = 0, w = (1 + y) * 9 + 1; x < 8; x++) {
          ubuf[o + x] = uws[w + x];
          vbuf[o + x] = vws[w + x];
        }
      }

      const m = mby * mbw + mbx;
      mbSegment[m] = segment;
      mbLuma[m] = luma;
      mbSkipped[m] = skipped;
      mbNonZero[m] = nonZero;
    }
    leftBorderY.fill(129);
    leftBorderU.fill(129);
    leftBorderV.fill(129);
  }

  if (filterLevel !== 0) {
    const levels = new Uint8Array(8);
    for (let seg = 0; seg < 4; seg++) {
      for (let bMode = 0; bMode < 2; bMode++) {
        const sg = segments[seg];
        let level = filterLevel;
        if (segmentsEnabled) level = sg.deltaValues ? level + sg.loopfilterLevel : sg.loopfilterLevel;
        level = level < 0 ? 0 : level > 63 ? 63 : level;
        if (lfAdjust) {
          level += refDelta[0];
          if (bMode === 1) level += modeDelta[0];
        }
        levels[seg * 2 + bMode] = level < 0 ? 0 : level > 63 ? 63 : level;
      }
    }
    for (let mby = 0; mby < mbh; mby++) {
      for (let mbx = 0; mbx < mbw; mbx++) {
        const m = mby * mbw + mbx;
        const bMode = mbLuma[m] === B_PRED;
        const level = levels[mbSegment[m] * 2 + (bMode ? 1 : 0)];
        if (level === 0) continue;
        const inner = bMode || (mbSkipped[m] === 0 && mbNonZero[m] === 1);
        filterMacroblock(ybuf, ubuf, vbuf, lumaW, chromaW, mbx, mby, level, sharpness, simpleFilter, inner);
      }
    }
  }

  return { width, height, mbw, ybuf, ubuf, vbuf };
}

/** loop_filter for one macroblock: left edge, inner vertical edges, top edge, inner horizontal edges. */
function filterMacroblock(
  ybuf: Uint8Array,
  ubuf: Uint8Array,
  vbuf: Uint8Array,
  lumaW: number,
  chromaW: number,
  mbx: number,
  mby: number,
  level: number,
  sharpness: number,
  simple: boolean,
  inner: boolean,
): void {
  let interior = level;
  if (sharpness > 0) {
    interior >>= sharpness > 4 ? 2 : 1;
    if (interior > 9 - sharpness) interior = 9 - sharpness;
  }
  if (interior === 0) interior = 1;
  const hev = level >= 40 ? 2 : level >= 15 ? 1 : 0;
  const mbEdge = (level + 2) * 2 + interior;
  const subEdge = level * 2 + interior;
  const y0 = mby * 16 * lumaW + mbx * 16;
  const c0 = mby * 8 * chromaW + mbx * 8;
  if (simple) {
    if (mbx > 0) simpleEdge(ybuf, y0, 1, lumaW, 16, mbEdge);
    if (inner) for (let x = 4; x < 16; x += 4) simpleEdge(ybuf, y0 + x, 1, lumaW, 16, subEdge);
    if (mby > 0) simpleEdge(ybuf, y0, lumaW, 1, 16, mbEdge);
    if (inner) for (let y = 4; y < 16; y += 4) simpleEdge(ybuf, y0 + y * lumaW, lumaW, 1, 16, subEdge);
    return;
  }
  if (mbx > 0) {
    mbEdgeFilter(ybuf, y0, 1, lumaW, 16, hev, interior, mbEdge);
    mbEdgeFilter(ubuf, c0, 1, chromaW, 8, hev, interior, mbEdge);
    mbEdgeFilter(vbuf, c0, 1, chromaW, 8, hev, interior, mbEdge);
  }
  if (inner) {
    for (let x = 4; x < 16; x += 4) subEdgeFilter(ybuf, y0 + x, 1, lumaW, 16, hev, interior, subEdge);
    subEdgeFilter(ubuf, c0 + 4, 1, chromaW, 8, hev, interior, subEdge);
    subEdgeFilter(vbuf, c0 + 4, 1, chromaW, 8, hev, interior, subEdge);
  }
  if (mby > 0) {
    mbEdgeFilter(ybuf, y0, lumaW, 1, 16, hev, interior, mbEdge);
    mbEdgeFilter(ubuf, c0, chromaW, 1, 8, hev, interior, mbEdge);
    mbEdgeFilter(vbuf, c0, chromaW, 1, 8, hev, interior, mbEdge);
  }
  if (inner) {
    for (let y = 4; y < 16; y += 4) subEdgeFilter(ybuf, y0 + y * lumaW, lumaW, 1, 16, hev, interior, subEdge);
    subEdgeFilter(ubuf, c0 + 4 * chromaW, chromaW, 1, 8, hev, interior, subEdge);
    subEdgeFilter(vbuf, c0 + 4 * chromaW, chromaW, 1, 8, hev, interior, subEdge);
  }
}

function iwht4x4(b: Int32Array): void {
  for (let i = 0; i < 4; i++) {
    const a1 = (b[i] + b[12 + i]) | 0;
    const b1 = (b[4 + i] + b[8 + i]) | 0;
    const c1 = (b[4 + i] - b[8 + i]) | 0;
    const d1 = (b[i] - b[12 + i]) | 0;
    b[i] = a1 + b1;
    b[4 + i] = c1 + d1;
    b[8 + i] = a1 - b1;
    b[12 + i] = d1 - c1;
  }
  for (let o = 0; o < 16; o += 4) {
    const a1 = (b[o] + b[o + 3]) | 0;
    const b1 = (b[o + 1] + b[o + 2]) | 0;
    const c1 = (b[o + 1] - b[o + 2]) | 0;
    const d1 = (b[o] - b[o + 3]) | 0;
    b[o] = (((a1 + b1) | 0) + 3) >> 3;
    b[o + 1] = (((c1 + d1) | 0) + 3) >> 3;
    b[o + 2] = (((a1 - b1) | 0) + 3) >> 3;
    b[o + 3] = (((d1 - c1) | 0) + 3) >> 3;
  }
}

// transform.rs works in i64: (x * 35468) >> 16 and x + ((x * 20091) >> 16), exact in f64 here.
const mul2 = (x: number): number => Math.floor((x * 35468) / 65536);
const mul1 = (x: number): number => x + Math.floor((x * 20091) / 65536);

/** idct4x4 of a block whose only coefficient is its DC: every output is (dc + 4) >> 3. */
function idctDc(b: Int32Array, o: number): void {
  b.fill(Math.floor((b[o] + 4) / 8), o, o + 16);
}

function idct4x4(b: Int32Array, o: number): void {
  for (let i = o; i < o + 4; i++) {
    const x0 = b[i];
    const x1 = b[i + 4];
    const x2 = b[i + 8];
    const x3 = b[i + 12];
    const a1 = x0 + x2;
    const b1 = x0 - x2;
    const c1 = mul2(x1) - mul1(x3);
    const d1 = mul1(x1) + mul2(x3);
    b[i] = a1 + d1;
    b[i + 4] = b1 + c1;
    b[i + 12] = a1 - d1;
    b[i + 8] = b1 - c1;
  }
  for (let i = o; i < o + 16; i += 4) {
    const x0 = b[i];
    const x1 = b[i + 1];
    const x2 = b[i + 2];
    const x3 = b[i + 3];
    const a1 = x0 + x2;
    const b1 = x0 - x2;
    const c1 = mul2(x1) - mul1(x3);
    const d1 = mul1(x1) + mul2(x3);
    b[i] = Math.floor((a1 + d1 + 4) / 8);
    b[i + 3] = Math.floor((a1 - d1 + 4) / 8);
    b[i + 1] = Math.floor((b1 + c1 + 4) / 8);
    b[i + 2] = Math.floor((b1 - c1 + 4) / 8);
  }
}

function addResidue(a: Uint8ClampedArray, r: Int32Array, ro: number, y0: number, x0: number, stride: number): void {
  let pos = y0 * stride + x0;
  for (let k = ro; k < ro + 16; k += 4, pos += stride) {
    a[pos] += r[k];
    a[pos + 1] += r[k + 1];
    a[pos + 2] += r[k + 2];
    a[pos + 3] += r[k + 3];
  }
}

function predictLuma(
  ws: Uint8ClampedArray,
  mbx: number,
  mby: number,
  mbw: number,
  luma: number,
  bpred: Uint8Array,
  res: Int32Array,
  coded: Uint8Array,
  top: Uint8Array,
  left: Uint8Array,
): void {
  const stride = 21;
  if (mby === 0) {
    ws.fill(127, 1, stride);
  } else {
    for (let i = 0; i < 16; i++) ws[1 + i] = top[mbx * 16 + i];
    if (mbx === mbw - 1) ws.fill(top[mbx * 16 + 15], 17, stride);
    else for (let i = 0; i < 4; i++) ws[17 + i] = top[mbx * 16 + 16 + i];
  }
  for (let i = 17; i < stride; i++) {
    ws[4 * stride + i] = ws[i];
    ws[8 * stride + i] = ws[i];
    ws[12 * stride + i] = ws[i];
  }
  for (let i = 0; i < 16; i++) ws[(i + 1) * stride] = mbx === 0 ? 129 : left[1 + i];
  ws[0] = mby === 0 ? 127 : mbx === 0 ? 129 : left[0];

  switch (luma) {
    case 1:
      predictV(ws, 16, stride);
      break;
    case 2:
      predictH(ws, 16, stride);
      break;
    case 3:
      predictTM(ws, 16, 1, 1, stride);
      break;
    case 0:
      predictDC(ws, 16, stride, mby !== 0, mbx !== 0);
      break;
    default:
      for (let sby = 0; sby < 4; sby++) {
        for (let sbx = 0; sbx < 4; sbx++) {
          const i = sbx + sby * 4;
          const y0 = sby * 4 + 1;
          const x0 = sbx * 4 + 1;
          predict4x4(ws, bpred[i], x0, y0, stride);
          if (coded[i] === 1) addResidue(ws, res, i * 16, y0, x0, stride);
        }
      }
  }
  if (luma !== B_PRED)
    for (let i = 0; i < 16; i++) if (coded[i] === 1) addResidue(ws, res, i * 16, 1 + (i >> 2) * 4, 1 + (i & 3) * 4, stride);

  left[0] = ws[16];
  for (let i = 0; i < 16; i++) left[1 + i] = ws[(i + 1) * stride + 16];
  for (let i = 0; i < 16; i++) top[mbx * 16 + i] = ws[16 * stride + 1 + i];
}

function predictChroma(
  ws: Uint8ClampedArray,
  mbx: number,
  mby: number,
  mode: number,
  res: Int32Array,
  coded: Uint8Array,
  first: number,
  top: Uint8Array,
  left: Uint8Array,
): void {
  const stride = 9;
  if (mby === 0) ws.fill(127, 1, stride);
  else for (let i = 0; i < 8; i++) ws[1 + i] = top[mbx * 8 + i];
  for (let y = 0; y < 8; y++) ws[(y + 1) * stride] = mbx === 0 ? 129 : left[1 + y];
  ws[0] = mby === 0 ? 127 : mbx === 0 ? 129 : left[0];
  switch (mode) {
    case 0:
      predictDC(ws, 8, stride, mby !== 0, mbx !== 0);
      break;
    case 1:
      predictV(ws, 8, stride);
      break;
    case 2:
      predictH(ws, 8, stride);
      break;
    default:
      predictTM(ws, 8, 1, 1, stride);
  }
  for (let i = 0; i < 4; i++) if (coded[first + i] === 1) addResidue(ws, res, (first + i) * 16, 1 + (i >> 1) * 4, 1 + (i & 1) * 4, stride);
  left[0] = ws[8];
  for (let i = 0; i < 8; i++) left[1 + i] = ws[(i + 1) * stride + 8];
  for (let i = 0; i < 8; i++) top[mbx * 8 + i] = ws[8 * stride + 1 + i];
}

/** predict_vpred at (1, 1): every row below copies the whole top border row, top-right included. */
function predictV(a: Uint8ClampedArray, size: number, stride: number): void {
  for (let y = 1; y <= size; y++) a.copyWithin(y * stride + 1, 1, stride);
}

/** predict_hpred at (1, 1): every row repeats its left border to the end of the row. */
function predictH(a: Uint8ClampedArray, size: number, stride: number): void {
  for (let y = 1; y <= size; y++) a.fill(a[y * stride], y * stride + 1, (y + 1) * stride);
}

function predictDC(a: Uint8ClampedArray, size: number, stride: number, above: boolean, left: boolean): void {
  let sum = 0;
  let shf = size === 8 ? 2 : 3;
  if (left) {
    for (let y = 0; y < size; y++) sum += a[(y + 1) * stride];
    shf++;
  }
  if (above) {
    for (let x = 1; x <= size; x++) sum += a[x];
    shf++;
  }
  const dc = !left && !above ? 128 : (sum + (1 << (shf - 1))) >> shf;
  for (let y = 0; y < size; y++) a.fill(dc, 1 + stride * (y + 1), 1 + stride * (y + 1) + size);
}

function predictTM(a: Uint8ClampedArray, size: number, x0: number, y0: number, stride: number): void {
  const above = (y0 - 1) * stride + x0;
  const p = a[above - 1];
  for (let y = 0; y < size; y++) {
    const row = (y0 + y) * stride + x0;
    const leftMinusP = a[row - 1] - p;
    for (let x = 0; x < size; x++) a[row + x] = leftMinusP + a[above + x];
  }
}

const avg3 = (l: number, t: number, r: number): number => (l + 2 * t + r + 2) >> 2;
const avg2 = (t: number, r: number): number => (t + r + 1) >> 1;

/** The ten 4x4 sub-block predictors (predict_b*pred in vp8.rs). */
function predict4x4(a: Uint8ClampedArray, mode: number, x0: number, y0: number, s: number): void {
  const o = y0 * s + x0;
  const t = o - s;
  switch (mode) {
    case 0: {
      let v = 4;
      for (let i = 0; i < 4; i++) v += a[t + i] + a[o + i * s - 1];
      v >>= 3;
      for (let i = 0; i < 4; i++) a.fill(v, o + i * s, o + i * s + 4);
      return;
    }
    case 1:
      predictTM(a, 4, x0, y0, s);
      return;
    case 2: {
      const p = a[t - 1];
      const v0 = avg3(p, a[t], a[t + 1]);
      const v1 = avg3(a[t], a[t + 1], a[t + 2]);
      const v2 = avg3(a[t + 1], a[t + 2], a[t + 3]);
      const v3 = avg3(a[t + 2], a[t + 3], a[t + 4]);
      for (let i = 0, r = o; i < 4; i++, r += s) {
        a[r] = v0;
        a[r + 1] = v1;
        a[r + 2] = v2;
        a[r + 3] = v3;
      }
      return;
    }
    case 3: {
      const p = a[t - 1];
      const l0 = a[o - 1];
      const l1 = a[o + s - 1];
      const l2 = a[o + 2 * s - 1];
      const l3 = a[o + 3 * s - 1];
      a.fill(avg3(p, l0, l1), o, o + 4);
      a.fill(avg3(l0, l1, l2), o + s, o + s + 4);
      a.fill(avg3(l1, l2, l3), o + 2 * s, o + 2 * s + 4);
      a.fill(avg3(l2, l3, l3), o + 3 * s, o + 3 * s + 4);
      return;
    }
    case 4: {
      const a0 = a[t],
        a1 = a[t + 1],
        a2 = a[t + 2],
        a3 = a[t + 3],
        a4 = a[t + 4],
        a5 = a[t + 5],
        a6 = a[t + 6],
        a7 = a[t + 7];
      const v0 = avg3(a0, a1, a2),
        v1 = avg3(a1, a2, a3),
        v2 = avg3(a2, a3, a4),
        v3 = avg3(a3, a4, a5);
      const v4 = avg3(a4, a5, a6),
        v5 = avg3(a5, a6, a7),
        v6 = avg3(a6, a7, a7);
      set4(a, o, v0, v1, v2, v3);
      set4(a, o + s, v1, v2, v3, v4);
      set4(a, o + 2 * s, v2, v3, v4, v5);
      set4(a, o + 3 * s, v3, v4, v5, v6);
      return;
    }
    case 5: {
      const e0 = a[o + 3 * s - 1],
        e1 = a[o + 2 * s - 1],
        e2 = a[o + s - 1],
        e3 = a[o - 1];
      const e4 = a[t - 1],
        e5 = a[t],
        e6 = a[t + 1],
        e7 = a[t + 2],
        e8 = a[t + 3];
      const v0 = avg3(e0, e1, e2),
        v1 = avg3(e1, e2, e3),
        v2 = avg3(e2, e3, e4),
        v3 = avg3(e3, e4, e5);
      const v4 = avg3(e4, e5, e6),
        v5 = avg3(e5, e6, e7),
        v6 = avg3(e6, e7, e8);
      set4(a, o, v3, v4, v5, v6);
      set4(a, o + s, v2, v3, v4, v5);
      set4(a, o + 2 * s, v1, v2, v3, v4);
      set4(a, o + 3 * s, v0, v1, v2, v3);
      return;
    }
    case 6: {
      const e1 = a[o + 2 * s - 1],
        e2 = a[o + s - 1],
        e3 = a[o - 1];
      const e4 = a[t - 1],
        e5 = a[t],
        e6 = a[t + 1],
        e7 = a[t + 2],
        e8 = a[t + 3];
      a[o + 3 * s] = avg3(e1, e2, e3);
      a[o + 2 * s] = avg3(e2, e3, e4);
      a[o + 3 * s + 1] = avg3(e3, e4, e5);
      a[o + s] = avg3(e3, e4, e5);
      a[o + 2 * s + 1] = avg2(e4, e5);
      a[o] = avg2(e4, e5);
      a[o + 3 * s + 2] = avg3(e4, e5, e6);
      a[o + s + 1] = avg3(e4, e5, e6);
      a[o + 2 * s + 2] = avg2(e5, e6);
      a[o + 1] = avg2(e5, e6);
      a[o + 3 * s + 3] = avg3(e5, e6, e7);
      a[o + s + 2] = avg3(e5, e6, e7);
      a[o + 2 * s + 3] = avg2(e6, e7);
      a[o + 2] = avg2(e6, e7);
      a[o + s + 3] = avg3(e6, e7, e8);
      a[o + 3] = avg2(e7, e8);
      return;
    }
    case 7: {
      const a0 = a[t],
        a1 = a[t + 1],
        a2 = a[t + 2],
        a3 = a[t + 3],
        a4 = a[t + 4],
        a5 = a[t + 5],
        a6 = a[t + 6],
        a7 = a[t + 7];
      a[o] = avg2(a0, a1);
      a[o + s] = avg3(a0, a1, a2);
      a[o + 2 * s] = avg2(a1, a2);
      a[o + 1] = avg2(a1, a2);
      a[o + s + 1] = avg3(a1, a2, a3);
      a[o + 3 * s] = avg3(a1, a2, a3);
      a[o + 2 * s + 1] = avg2(a2, a3);
      a[o + 2] = avg2(a2, a3);
      a[o + 3 * s + 1] = avg3(a2, a3, a4);
      a[o + s + 2] = avg3(a2, a3, a4);
      a[o + 2 * s + 2] = avg2(a3, a4);
      a[o + 3] = avg2(a3, a4);
      a[o + 3 * s + 2] = avg3(a3, a4, a5);
      a[o + s + 3] = avg3(a3, a4, a5);
      a[o + 2 * s + 3] = avg3(a4, a5, a6);
      a[o + 3 * s + 3] = avg3(a5, a6, a7);
      return;
    }
    case 8: {
      const e0 = a[o + 3 * s - 1],
        e1 = a[o + 2 * s - 1],
        e2 = a[o + s - 1],
        e3 = a[o - 1];
      const e4 = a[t - 1],
        e5 = a[t],
        e6 = a[t + 1],
        e7 = a[t + 2];
      a[o + 3 * s] = avg2(e0, e1);
      a[o + 3 * s + 1] = avg3(e0, e1, e2);
      a[o + 2 * s] = avg2(e1, e2);
      a[o + 3 * s + 2] = avg2(e1, e2);
      a[o + 2 * s + 1] = avg3(e1, e2, e3);
      a[o + 3 * s + 3] = avg3(e1, e2, e3);
      a[o + 2 * s + 2] = avg2(e2, e3);
      a[o + s] = avg2(e2, e3);
      a[o + 2 * s + 3] = avg3(e2, e3, e4);
      a[o + s + 1] = avg3(e2, e3, e4);
      a[o + s + 2] = avg2(e3, e4);
      a[o] = avg2(e3, e4);
      a[o + s + 3] = avg3(e3, e4, e5);
      a[o + 1] = avg3(e3, e4, e5);
      a[o + 2] = avg3(e4, e5, e6);
      a[o + 3] = avg3(e5, e6, e7);
      return;
    }
    default: {
      const l0 = a[o - 1],
        l1 = a[o + s - 1],
        l2 = a[o + 2 * s - 1],
        l3 = a[o + 3 * s - 1];
      a[o] = avg2(l0, l1);
      a[o + 1] = avg3(l0, l1, l2);
      a[o + 2] = avg2(l1, l2);
      a[o + s] = avg2(l1, l2);
      a[o + 3] = avg3(l1, l2, l3);
      a[o + s + 1] = avg3(l1, l2, l3);
      a[o + s + 2] = avg2(l2, l3);
      a[o + 2 * s] = avg2(l2, l3);
      a[o + s + 3] = avg3(l2, l3, l3);
      a[o + 2 * s + 1] = avg3(l2, l3, l3);
      a[o + 2 * s + 2] = l3;
      a[o + 2 * s + 3] = l3;
      a.fill(l3, o + 3 * s, o + 3 * s + 4);
    }
  }
}

function set4(a: Uint8ClampedArray, o: number, v0: number, v1: number, v2: number, v3: number): void {
  a[o] = v0;
  a[o + 1] = v1;
  a[o + 2] = v2;
  a[o + 3] = v3;
}

// loop_filter.rs. Each filter works across the edge before point, stepping s (1 across a vertical
// edge, the stride across a horizontal one): p3 p2 p1 p0 | q0 q1 q2 q3.
const c = (v: number): number => (v < -128 ? -128 : v > 127 ? 127 : v);

/** common_adjust on the edge at p: returns the filter value a (applied to p0 and q0). */
function commonAdjust(outerTaps: boolean, px: Uint8Array, p: number, s: number): number {
  const p1 = px[p - 2 * s] - 128;
  const p0 = px[p - s] - 128;
  const q0 = px[p] - 128;
  const q1 = px[p + s] - 128;
  const a = c((outerTaps ? c(p1 - q1) : 0) + 3 * (q0 - p0));
  const b = c(a + 3) >> 3;
  const a2 = c(a + 4) >> 3;
  px[p] = c(q0 - a2) + 128;
  px[p - s] = c(p0 + b) + 128;
  return a2;
}

/** simple_segment over count points p, p + along, ... */
function simpleEdge(px: Uint8Array, p: number, s: number, along: number, count: number, edge: number): void {
  for (let k = 0; k < count; k++, p += along) {
    const p1 = px[p - 2 * s];
    const p0 = px[p - s];
    const q0 = px[p];
    const q1 = px[p + s];
    if (Math.abs(p0 - q0) * 2 + (Math.abs(p1 - q1) >> 1) > edge) continue;
    const a = c(c(p1 - q1) + 3 * (q0 - p0));
    px[p] = c(q0 - 128 - (c(a + 4) >> 3)) + 128;
    px[p - s] = c(p0 - 128 + (c(a + 3) >> 3)) + 128;
  }
}

/** should_filter_* on p3 p2 p1 p0 | q0 q1 q2 q3. */
function shouldFilter(px: Uint8Array, p: number, s: number, interior: number, edge: number): boolean {
  const p1 = px[p - 2 * s],
    p0 = px[p - s],
    q0 = px[p],
    q1 = px[p + s];
  if (Math.abs(p0 - q0) * 2 + (Math.abs(p1 - q1) >> 1) > edge) return false;
  const p2 = px[p - 3 * s],
    q2 = px[p + 2 * s];
  return (
    Math.abs(px[p - 4 * s] - p2) <= interior &&
    Math.abs(p2 - p1) <= interior &&
    Math.abs(p1 - p0) <= interior &&
    Math.abs(px[p + 3 * s] - q2) <= interior &&
    Math.abs(q2 - q1) <= interior &&
    Math.abs(q1 - q0) <= interior
  );
}

/** subblock_filter_* over count points. */
function subEdgeFilter(
  px: Uint8Array,
  p: number,
  s: number,
  along: number,
  count: number,
  hev: number,
  interior: number,
  edge: number,
): void {
  for (let k = 0; k < count; k++, p += along) {
    if (!shouldFilter(px, p, s, interior, edge)) continue;
    const hv = Math.abs(px[p - 2 * s] - px[p - s]) > hev || Math.abs(px[p + s] - px[p]) > hev;
    const a = (commonAdjust(hv, px, p, s) + 1) >> 1;
    if (!hv) {
      px[p + s] = c(px[p + s] - 128 - a) + 128;
      px[p - 2 * s] = c(px[p - 2 * s] - 128 + a) + 128;
    }
  }
}

/** macroblock_filter_* over count points. */
function mbEdgeFilter(
  px: Uint8Array,
  p: number,
  s: number,
  along: number,
  count: number,
  hev: number,
  interior: number,
  edge: number,
): void {
  for (let k = 0; k < count; k++, p += along) {
    if (!shouldFilter(px, p, s, interior, edge)) continue;
    const p1 = px[p - 2 * s] - 128;
    const p0 = px[p - s] - 128;
    const q0 = px[p] - 128;
    const q1 = px[p + s] - 128;
    if (Math.abs(p1 - p0) > hev || Math.abs(q1 - q0) > hev) {
      commonAdjust(true, px, p, s);
      continue;
    }
    const p2 = px[p - 3 * s] - 128;
    const q2 = px[p + 2 * s] - 128;
    const w = c(c(p1 - q1) + 3 * (q0 - p0));
    let a = c((27 * w + 63) >> 7);
    px[p] = c(q0 - a) + 128;
    px[p - s] = c(p0 + a) + 128;
    a = c((18 * w + 63) >> 7);
    px[p + s] = c(q1 - a) + 128;
    px[p - 2 * s] = c(p1 + a) + 128;
    a = c((9 * w + 63) >> 7);
    px[p + 2 * s] = c(q2 - a) + 128;
    px[p - 3 * s] = c(p2 + a) + 128;
  }
}

// yuv.rs: mulhi(v, k) = (v * k) >> 8 per term, then clip((sum) >> 6).
const Y_TERM = new Int32Array(256);
const R_V = new Int32Array(256);
const G_U = new Int32Array(256);
const G_V = new Int32Array(256);
const B_U = new Int32Array(256);
for (let v = 0; v < 256; v++) {
  Y_TERM[v] = (v * 19077) >> 8;
  R_V[v] = ((v * 26149) >> 8) - 14234;
  G_U[v] = (v * 6419) >> 8;
  G_V[v] = ((v * 13320) >> 8) - 8708;
  B_U[v] = ((v * 33050) >> 8) - 17685;
}

/** clip((sum) >> 6) for every reachable sum >> 6, offset by 512. */
const CLIP = new Uint32Array(1100);
for (let i = 0; i < CLIP.length; i++) CLIP[i] = i < 512 ? 0 : i > 767 ? 255 : i - 512;

/**
 * Convert to RGBA with image-webp's bilinear ("fancy") chroma upsampling, opaque, writing
 * width * height pixels into out (rows of the frame's own width).
 *
 * yuv.rs computes each chroma value as (9 near + 3 neighbour + 3 far + diagonal + 8) / 16, or
 * (12 near + 4 neighbour + 8) / 16 on the first and last rows; with t = 3 near + far per chroma
 * column (4 near on those rows) that is (3 t[k] + t[k + 1] + 8) >> 4, the same integers.
 */
export function vp8ToRgba(f: Vp8Frame, out: Uint8Array): void {
  const { width, height, ybuf, ubuf, vbuf } = f;
  if (width === 0 || height === 0 || out.length < width * height * 4 || out.byteOffset % 4 !== 0) bad("VP8 frame does not fit its canvas");
  const o = new Uint32Array(out.buffer, out.byteOffset, width * height);
  const bw = f.mbw * 16;
  const cbw = f.mbw * 8;
  const cw = (width + 1) >> 1;
  const tu = new Int32Array(cw);
  const tv = new Int32Array(cw);
  fillRow(o, 0, ybuf, 0, ubuf, vbuf, 0, 0, width, cw, tu, tv);
  let y = 1;
  for (; y + 1 < height; y += 2) {
    const near = ((y - 1) >> 1) * cbw;
    const far = ((y + 1) >> 1) * cbw;
    fillRow(o, y * width, ybuf, y * bw, ubuf, vbuf, near, far, width, cw, tu, tv);
    fillRow(o, (y + 1) * width, ybuf, (y + 1) * bw, ubuf, vbuf, far, near, width, cw, tu, tv);
  }
  if (y < height) {
    const last = (((height + 1) >> 1) - 1) * cbw;
    fillRow(o, y * width, ybuf, y * bw, ubuf, vbuf, last, last, width, cw, tu, tv);
  }
}

function rgba(yv: number, u: number, v: number): number {
  const yy = Y_TERM[yv] + 32768;
  return (CLIP[(yy + R_V[v]) >> 6] | (CLIP[(yy - G_U[u] - G_V[v]) >> 6] << 8) | (CLIP[(yy + B_U[u]) >> 6] << 16) | 0xff000000) >>> 0;
}

/** One output row from chroma rows near and far (the same row for a single-row pass). */
function fillRow(
  o: Uint32Array,
  oi: number,
  ys: Uint8Array,
  yi: number,
  us: Uint8Array,
  vs: Uint8Array,
  near: number,
  far: number,
  width: number,
  cw: number,
  tu: Int32Array,
  tv: Int32Array,
): void {
  for (let k = 0; k < cw; k++) {
    tu[k] = 3 * us[near + k] + us[far + k];
    tv[k] = 3 * vs[near + k] + vs[far + k];
  }
  o[oi] = rgba(ys[yi], (4 * tu[0] + 8) >> 4, (4 * tv[0] + 8) >> 4);
  const pairs = (width - 1) >> 1;
  for (let k = 0; k < pairs; k++) {
    const u0 = tu[k],
      u1 = tu[k + 1],
      v0 = tv[k],
      v1 = tv[k + 1];
    const x = 1 + 2 * k;
    o[oi + x] = rgba(ys[yi + x], (3 * u0 + u1 + 8) >> 4, (3 * v0 + v1 + 8) >> 4);
    o[oi + x + 1] = rgba(ys[yi + x + 1], (3 * u1 + u0 + 8) >> 4, (3 * v1 + v0 + 8) >> 4);
  }
  if ((width & 1) === 0) o[oi + width - 1] = rgba(ys[yi + width - 1], (4 * tu[cw - 1] + 8) >> 4, (4 * tv[cw - 1] + 8) >> 4);
}
