/** Only what the tests use. The package has no types of its own. */
declare module "pngjs" {
    interface Raster { width: number; height: number; data: Buffer }
    export const PNG: {sync: {
        write(image: Raster, options?: {filterType?: number; deflateLevel?: number}): Buffer;
        read(file: Buffer): Raster;
    }};
}
