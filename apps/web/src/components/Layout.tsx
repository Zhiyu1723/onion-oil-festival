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
          <Link
            className="brand"
            to="/"
            aria-label="“宝贝回家”——沐沐寻物"
          >
            <span className="brand-seal" aria-hidden="true">
              <img src="/tsinghua-crest.png" alt="" />
            </span>
            <span>
              <strong>宝贝回家</strong>
              <small>清华大学 · 水木书院 · 沐沐寻物</small>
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
          <div className="footer-brand">
            <img
              className="footer-crest"
              src="/tsinghua-crest.png"
              alt=""
              aria-hidden="true"
            />
            <div>
              <p className="footer-title">
                “宝贝回家”——沐沐寻物 · 清华大学水木书院从游节
              </p>
              <p className="footer-subtitle">
                水木清华 · 守望相助 · 只提供校园失物招领公开线索与转交联系渠道
              </p>
            </div>
          </div>
          <p className="footer-disclaimer">
            不保管物品，不判断归属，不参与线下交接与纠纷处理。
          </p>
        </div>
      </footer>
    </>
  );
}
