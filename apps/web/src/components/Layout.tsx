import { useEffect } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [pathname]);
  return null;
}

export function Layout() {
  return (
    <>
      <ScrollToTop />
      <a className="skip-link" href="#main-content">
        跳到主要内容
      </a>
      <header className="site-header">
        <div className="shell header-inner">
          <Link className="brand" to="/" aria-label="归寻首页">
            <span className="brand-seal" aria-hidden="true">
              归
            </span>
            <span>
              <strong>归寻</strong>
              <small>校园失物招领信息板</small>
            </span>
          </Link>
          <nav
            className="main-nav"
            aria-label="主导航"
            data-role="nav"
            data-height-px="44"
            data-single-line="true"
          >
            <NavLink to="/">信息检索</NavLink>
            <NavLink to="/publish">发布信息</NavLink>
            <NavLink to="/me">我的记录</NavLink>
          </nav>
        </div>
      </header>

      <main id="main-content">
        <Outlet />
      </main>

      <footer className="site-footer">
        <div className="shell footer-inner">
          <p>归寻只提供信息发布与联系渠道。</p>
          <p>不保管物品，不判断归属，不参与线下交接与纠纷处理。</p>
        </div>
      </footer>
    </>
  );
}
