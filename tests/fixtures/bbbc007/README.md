# BBBC007 real-data crop (hand-outlined cells)

Three 128x128 arrays cropped from one real field (rows 256:384, columns 192:320) of the
Broad Bioimage Benchmark Collection "Drosophila Kc167 cells" set, image `A9 p10`.
Copied unchanged from the cp-anywhere v0.0.8 repository (`reference/vendor/bbbc007/`).

- `dna.npy`: DNA stain, uint8.
- `actin.npy`: actin stain, uint8.
- `cells.npy`: hand-outlined cells as integer labels, int32, 4 objects. Cells touching the
  crop border are not labelled.

Source: <https://bbbc.broadinstitute.org/BBBC007>, CC0 (Anne Carpenter waived all rights to
the images and ground truth). SHA-256:

    04cbc775afbcae64176c7fa0c4424e54744f54b2a851f819d5b67f9d25e8d313  dna.npy
    5ba36077ddc7c6d15ffd75f2d7406d26465659b0817894b5414ec2fd48fe9736  actin.npy
    7abab2504cdd3f73b249919404a07cee65aef3e98c132a218c494989e31c0216  cells.npy
