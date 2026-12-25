import sharp from "sharp";

/** Enough for a 50 megapixel phone. A small file can claim to be far larger and would then fill the memory. */
const MAX_PIXELS = 64_000_000;
const PHOTO_SIZE = 1600;
const THUMBNAIL_SIZE = 480;

// Only these three formats reach a decoder, whatever a file calls itself
sharp.block({ operation: ["VipsForeignLoad"] });
sharp.unblock({ operation: ["VipsForeignLoadJpegBuffer", "VipsForeignLoadPngBuffer", "VipsForeignLoadWebpBuffer"] });
sharp.cache(false);

/** The file cannot become a photo, now or later. The message is for the citizen. */
export class BadImageError extends Error {}

/** Draws the picture again, turned the right way up. sharp leaves out all metadata, including the GPS position. */
export async function makePhoto(original: Uint8Array): Promise<{ photo: Buffer; thumbnail: Buffer }> {
    const draw = (size: number) =>
        sharp(original, { limitInputPixels: MAX_PIXELS, failOn: "error" })
            .rotate()
            .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
            .webp({ quality: 80 })
            .timeout({ seconds: 10 })
            .toBuffer();
    try {
        return { photo: await draw(PHOTO_SIZE), thumbnail: await draw(THUMBNAIL_SIZE) };
    } catch (err) {
        if (String(err).includes("timeout")) throw err; // a busy machine, not a bad photo
        throw new BadImageError(
            String(err).includes("pixel limit") ? "The photo has too many pixels" : "The file is not a readable JPEG, PNG or WebP photo"
        );
    }
}
