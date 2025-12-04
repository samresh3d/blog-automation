export type LengthPreset = "short" | "medium" | "detailed";

export interface LengthPresetConfig {
  key: LengthPreset;
  label: string;
  planner: {
    minSections: number;
    maxSections: number;
    bulletCount: {
      min: number;
      max: number;
    };
  };
  writer: {
    minParagraphs: number;
    maxParagraphs: number;
    sentencesPerParagraph: {
      min: number;
      max: number;
    };
  };
}

export const LENGTH_PRESET_CONFIG: Record<LengthPreset, LengthPresetConfig> = {
  short: {
    key: "short",
    label: "Short",
    planner: {
      minSections: 4,
      maxSections: 5,
      bulletCount: {
        min: 2,
        max: 3,
      },
    },
    writer: {
      minParagraphs: 4,
      maxParagraphs: 6,
      sentencesPerParagraph: {
        min: 3,
        max: 4,
      },
    },
  },
  medium: {
    key: "medium",
    label: "Medium",
    planner: {
      minSections: 6,
      maxSections: 7,
      bulletCount: {
        min: 3,
        max: 4,
      },
    },
    writer: {
      minParagraphs: 8,
      maxParagraphs: 10,
      sentencesPerParagraph: {
        min: 4,
        max: 5,
      },
    },
  },
  detailed: {
    key: "detailed",
    label: "Detailed",
    planner: {
      minSections: 8,
      maxSections: 10,
      bulletCount: {
        min: 3,
        max: 5,
      },
    },
    writer: {
      minParagraphs: 12,
      maxParagraphs: 16,
      sentencesPerParagraph: {
        min: 5,
        max: 6,
      },
    },
  },
};

export const DEFAULT_LENGTH_PRESET: LengthPreset = "medium";

export const isLengthPreset = (value: unknown): value is LengthPreset =>
  typeof value === "string" && value in LENGTH_PRESET_CONFIG;
