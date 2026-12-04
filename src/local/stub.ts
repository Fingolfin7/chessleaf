/** The web build has no on-device library; the installed app replaces this module. */
export function passageRoutes(): never {
  throw new Error("On-device passage routes are only part of the installed app.");
}
export async function startLocalLibrary(): Promise<never> {
  throw new Error("The on-device library is only part of the installed app.");
}
export async function localPagePicture(): Promise<never> {
  throw new Error("The on-device library is only part of the installed app.");
}
