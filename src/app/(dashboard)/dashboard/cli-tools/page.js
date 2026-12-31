import CLIToolsPageClient from "./CLIToolsPageClient";

export default async function CLIToolsPage({ searchParams }) {
  const params = await searchParams;
  const initialTool = params?.tool || "claude";
  return <CLIToolsPageClient initialTool={initialTool} />;
}
