Component({
  options: {
    addGlobalClass: true,
    styleIsolation: "apply-shared"
  },

  properties: {
    active: {
      type: String,
      value: "home"
    }
  },

  methods: {
    switchPage(event: WechatMiniprogram.TouchEvent) {
      const page = event.currentTarget.dataset.page as string;
      if (!page || page === this.data.active) {
        return;
      }

      const routes: Record<string, string> = {
        home: "/pages/home/index",
        map: "/pages/map/index",
        publish: "/pages/publish/index",
        nfc: "/pages/nfc/index",
        me: "/pages/me/index"
      };
      const url = routes[page];
      if (url) {
        wx.reLaunch({ url });
      }
    }
  }
});
