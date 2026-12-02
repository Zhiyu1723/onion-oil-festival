import { resolveAssetUrl } from "../../config";
import type { ItemSummary } from "../../types";
import {
  formatShortDate,
  statusLabel,
  typeGlyph,
  typeLabel
} from "../../utils/catalog";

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
              : ""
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
