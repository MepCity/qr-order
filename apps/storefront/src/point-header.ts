/**
 * The guest page's QR token, passed by src/proxy.ts to the root layout: it sets `<html lang>`
 * from the menu (src/server/request-menu.ts), and a layout cannot read a child segment's params.
 * Set for exactly the guest page path; any copy a browser sends is removed first.
 */
export const POINT_HEADER = 'x-storefront-point';
