import { Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { AdminPage } from "./pages/AdminPage";
import { DashboardPage } from "./pages/DashboardPage";
import { HomePage } from "./pages/HomePage";
import { ItemDetailPage } from "./pages/ItemDetailPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { PublishPage } from "./pages/PublishPage";

export function App() {
  return (
    <Routes>
      {/* 管理页放在 Layout 之外：它是运营工具，
          不该套用面向访客的站点框架与底部导航。 */}
      <Route path="admin" element={<AdminPage />} />
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="publish" element={<PublishPage />} />
        <Route path="items/:id" element={<ItemDetailPage />} />
        <Route path="me" element={<DashboardPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
