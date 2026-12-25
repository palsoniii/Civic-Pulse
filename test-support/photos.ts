import { randomUUID } from "node:crypto";
import sharp from "sharp";

const canvas = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#c84" }, limitInputPixels: false });

/** Like a phone makes them: with a GPS position, a camera name, and lying on its side. */
export const phonePhoto = (): Promise<Buffer> =>
    canvas(2400, 1200)
        .withMetadata({ orientation: 6 })
        .withExifMerge({ IFD0: { Make: "SecretCam" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "19/1 4/1 33/1", GPSLongitudeRef: "E", GPSLongitude: "72/1 52/1 37/1" } })
        .jpeg().toBuffer();

/** A few hundred kilobytes that unpack to 100 million pixels */
export const hugePixels = (): Promise<Buffer> => canvas(10_000, 10_000).png().toBuffer();

/**
 * Sends the form the way browsers do. Node's own FormData leaves out the line break at the very end, and the local
 * storage container refuses files over 4 KB without it.
 */
export async function postForm(form: { url: string; fields: Record<string, string> }, file: Uint8Array): Promise<number> {
    const boundary = `----test${randomUUID()}`;
    const fields = Object.entries(form.fields).map(([name, value]) =>
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
    const body = Buffer.concat([
        Buffer.from(`${fields.join("")}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="photo"\r\n\r\n`),
        file,
        Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const headers = { "content-type": `multipart/form-data; boundary=${boundary}` };
    return (await fetch(form.url, { method: "POST", headers, body })).status;
}
