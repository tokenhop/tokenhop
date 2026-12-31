import { restartHeadroomProxy } from "@/lib/headroom/process";
import { launchHeadroom } from "../_launch.js";

export const dynamic = "force-dynamic";

export async function POST() {
  return launchHeadroom(restartHeadroomProxy);
}
