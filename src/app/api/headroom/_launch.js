import { NextResponse } from "next/server";
import { getSettings } from "@/lib/db/index.js";
import { DEFAULT_HEADROOM_URL, isLoopbackHeadroomUrl } from "@/lib/headroom/detect";
import { ACTIVE } from "@/shared/brand";

function parsePortFromUrl(url) {
  try {
    const u = new URL(url);
    const p = parseInt(u.port, 10);
    if (p > 0 && p < 65536) return p;
  } catch {
    /* ignore, fall through to default */
  }
  return null;
}

/**
 * POST handler shared by the start and restart routes.
 * @param {Function} launch - startHeadroomProxy or restartHeadroomProxy
 */
export async function launchHeadroom(launch) {
  try {
    const settings = await getSettings();
    const url = settings.headroomUrl || DEFAULT_HEADROOM_URL;
    if (!isLoopbackHeadroomUrl(url)) {
      return NextResponse.json(
        {
          error: `External Headroom proxies must be started outside ${ACTIVE.name}`,
          code: "EXTERNAL_PROXY",
        },
        { status: 400 },
      );
    }
    const port = parsePortFromUrl(url) || 8787;
    const result = await launch({
      port,
      codeAware: settings.headroomCodeAware === true,
      kompress: settings.headroomKompress !== false,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    const status = error.code === "NOT_INSTALLED" ? 400 : 500;
    return NextResponse.json({ error: error.message, code: error.code || null }, { status });
  }
}
