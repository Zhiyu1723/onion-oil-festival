import { resolveAssetUrl } from "../../config";
import type { ItemSummary } from "../../types";
import {
  formatShortDate,
  statusLabel,
  typeGlyph,
  typeLabel
} from "../../utils/catalog";
import { formatDistance, isUsableCoordinate } from "../../utils/location";

interface CardViewModel {
  id: string;
  type: "lost" | "found";
  glyph: string;
  typeLabel: string;
  statusLabel: string;
  statusClass: string;
  title: string;
  category: string;
  description: string;
  location: string;
  timeLabel: string;
  imageUrl: string;
  matchReason: string;
  scoreLabel: string;
  /** 「就在附近 / 约 120 米」。仅附近模式下有值。 */
  distanceLabel: string;
  /** 是否已有地图标记（决定要不要显示定位图标）。 */
  hasCoordinate: boolean;
}

Component({
  options: {
    addGlobalClass: true,
    styleIsolation: "apply-shared"
  },

  properties: {
    item: {
      type: Object,
      value: null
    }
  },

  data: {
    viewModel: null as CardViewModel | null
  },

  observers: {
    item(value: ItemSummary | null) {
      if (!value?.id) {
        this.setData({ viewModel: null });
        return;
      }

      this.setData({
        viewModel: {
          id: value.id,
          type: value.type,
          glyph: typeGlyph(value.type),
          typeLabel: typeLabel(value.type),
          statusLabel: statusLabel(value.status),
          statusClass: `status--${value.status}`,
          title: value.title,
          category: value.category,
          description: value.description,
          location: value.location,
          timeLabel: formatShortDate(value.occurredAt),
          imageUrl: resolveAssetUrl(value.coverImage),
          matchReason: value.matchReason ?? "",
          scoreLabel:
            typeof value.relevanceScore === "number"
              ? `线索相似 ${value.relevanceScore}%`
              : "",
          /*
           * 距离只在服务端返回了 `distanceMeters` 时才显示。
           *
           * 刻意不在客户端自己算：列表里卡片没有「参照点」的上下文，
           * 若自己拿某个默认中心去算，会给出与「附近」排序不一致的数字。
           * 服务端什么时候给、就什么时候显示。
           */
          distanceLabel: formatDistance(value.distanceMeters),
          hasCoordinate: isUsableCoordinate(value.latitude, value.longitude)
        }
      });
    }
  },

  methods: {
    openItem() {
      const item = this.data.viewModel;
      if (!item) {
        return;
      }
      wx.navigateTo({
        url: `/pages/detail/index?id=${encodeURIComponent(item.id)}`
      });
    }
  }
});
