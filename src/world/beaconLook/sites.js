/**
 * Seven identities for the Beacon Spires (spec beacon-realism B10): one generator, seven
 * parameter sets. The pedestal plan, the wake rules and the collider never vary; only the
 * shaft, hoop, head and site dressing do.
 *
 * Heights: `total` is the spire above the pedestal top (shaft + lantern). The standard spire
 * (Rib Lantern) is a 46 m shaft and a 6 m lantern (spec 2.2).
 * @module world/beaconLook/sites
 */

const DEG = Math.PI / 180;

/** Standard stage proportions (spec 2.2: 13.2 / 10.8 / 8.8 / 7.3 / 5.9 m of a 46 m shaft). */
export const STAGE_FRACTIONS = Object.freeze([13.2 / 46, 10.8 / 46, 8.8 / 46, 7.3 / 46, 5.9 / 46]);

/**
 * @typedef {Object} SiteLook
 * @property {number} total       spire height above the pedestal top, m
 * @property {number} lantern     lantern height, m
 * @property {number} sideFoot    shaft side at the foot, m
 * @property {number} sideTop     shaft side at the top, m
 * @property {number} twist       total twist, radians
 * @property {number} lean        lean of the whole spire, radians
 * @property {number} hoopR       hoop radius, m
 * @property {number} hoopBand    hoop band height, m
 * @property {number} hoopFrac    hoop centre as a fraction of the shaft height
 * @property {number} throat      lantern throat diameter, m
 * @property {number} finial      finial spike above the lantern, m (0 none)
 * @property {number} tubes       bronze tubes hanging from the hoop (0 none)
 * @property {number} fallen      fallen blocks in the court
 * @property {number} missing     blocks missing from the top stage
 * @property {string} siteStone   site stone (steps, kerb, paving), sRGB
 * @property {string} stoneTint   multiplier on the shaft stone, sRGB
 * @property {number} varnish     desert varnish strength 0..1.5
 * @property {number} salt        salt crust on the lowest metres 0..1
 * @property {boolean} bothDrift  drift on both sides (canyon wind)
 * @property {number} [shear]     sheared head: the top broken off on a slant this deep, m (Quiet Tooth)
 * @property {number} [flare]     bell flare of the hoop's lower flange, m (Salt Bell)
 */

/** @type {Readonly<Record<string, Readonly<SiteLook>>>} */
export const SITE_LOOK = Object.freeze({
  'low-hum': Object.freeze({
    total: 44, lantern: 5, sideFoot: 6.4, sideTop: 3.4, twist: 40 * DEG, lean: 0,
    hoopR: 8.0, hoopBand: 3.0, hoopFrac: 0.62, throat: 2.0, finial: 0, tubes: 0, fallen: 6, missing: 3,
    siteStone: '#756552', stoneTint: '#D4CCC4', varnish: 1.4, salt: 0, bothDrift: false,
  }),
  'quiet-tooth': Object.freeze({
    total: 50, lantern: 6, sideFoot: 6.4, sideTop: 3.0, twist: 60 * DEG, lean: 2.5 * DEG,
    hoopR: 7.0, hoopBand: 2.2, hoopFrac: 0.7, throat: 1.6, finial: 0, tubes: 0, fallen: 9, missing: 5, shear: 4.2,
    siteStone: '#80604C', stoneTint: '#FFFFFF', varnish: 1, salt: 0, bothDrift: false,
  }),
  'salt-bell': Object.freeze({
    total: 48, lantern: 6, sideFoot: 6.4, sideTop: 3.0, twist: 55 * DEG, lean: 0,
    hoopR: 7.6, hoopBand: 2.6, hoopFrac: 0.68, throat: 1.6, finial: 0, tubes: 0, fallen: 6, missing: 4, flare: 0.7,
    siteStone: '#A39A8C', stoneTint: '#FFF8F0', varnish: 0.6, salt: 1, bothDrift: false,
  }),
  'rib-lantern': Object.freeze({
    total: 52, lantern: 6, sideFoot: 6.4, sideTop: 3.0, twist: 60 * DEG, lean: 0,
    hoopR: 7.4, hoopBand: 2.2, hoopFrac: 32 / 46, throat: 1.6, finial: 0, tubes: 0, fallen: 7, missing: 4,
    siteStone: '#86745E', stoneTint: '#FFFFFF', varnish: 1, salt: 0, bothDrift: false,
  }),
  'ash-choir': Object.freeze({
    total: 50, lantern: 6, sideFoot: 6.4, sideTop: 3.0, twist: 50 * DEG, lean: 0,
    hoopR: 7.4, hoopBand: 2.2, hoopFrac: 0.68, throat: 1.6, finial: 0, tubes: 9, fallen: 6, missing: 3,
    siteStone: '#575049', stoneTint: '#E0DCD8', varnish: 1.5, salt: 0, bothDrift: false,
  }),
  'narrow-voice': Object.freeze({
    total: 60, lantern: 6.5, sideFoot: 6.0, sideTop: 2.4, twist: 70 * DEG, lean: 0,
    hoopR: 6.2, hoopBand: 2.0, hoopFrac: 0.74, throat: 1.3, finial: 0, tubes: 0, fallen: 5, missing: 3,
    siteStone: '#855D42', stoneTint: '#FFFFFF', varnish: 1, salt: 0, bothDrift: true,
  }),
  'ember-reed': Object.freeze({
    total: 56, lantern: 6, sideFoot: 5.8, sideTop: 2.6, twist: 60 * DEG, lean: 0,
    hoopR: 6.6, hoopBand: 1.2, hoopFrac: 0.7, throat: 1.4, finial: 7, tubes: 0, fallen: 6, missing: 4,
    siteStone: '#7A4E38', stoneTint: '#F4E6DC', varnish: 1.1, salt: 0, bothDrift: false,
  }),
});

/** The standard spire (Rib Lantern) for anything without an id. */
export const STANDARD_LOOK = SITE_LOOK['rib-lantern'];

/**
 * Look parameters for a spire id (the standard spire for an unknown id).
 * @param {string} id
 * @returns {Readonly<SiteLook>}
 */
export function lookFor(id) {
  return SITE_LOOK[id] ?? STANDARD_LOOK;
}

/** Shaft height (total minus lantern). */
export const shaftHeight = (look) => look.total - look.lantern;
