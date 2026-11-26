import type { Metadata } from "next";
import AdminApp from "./admin-app";

export const metadata: Metadata = { title: "운영자 대시보드", robots: { index: false, follow: false } };

export default function AdminPage() {
  return <AdminApp />;
}
