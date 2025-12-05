import { OllamaClient } from "../llm/OllamaClient";
import { StrapiClient } from "../strapi/StrapiClient";
import { JsonRepairAgent } from "../agents/JsonRepairAgent";
import { TopicPlannerAgent } from "../agents/TopicPlannerAgent";
import { ArticleWriterAgent } from "../agents/ArticleWriterAgent";
import { ArticleQAAgent } from "../agents/ArticleQAAgent";
import { SEOAgent } from "../agents/SEOAgent";
import { ArticleCrew } from "./ArticleCrew";
import { LengthPreset } from "../types/LengthPreset";

export const createArticleCrew = (lengthPreset: LengthPreset): ArticleCrew => {
  const ollamaClient = new OllamaClient({ lengthPreset });
  const strapiClient = new StrapiClient();

  const jsonRepair = new JsonRepairAgent(ollamaClient);
  const topicPlanner = new TopicPlannerAgent(ollamaClient, jsonRepair);
  const articleWriter = new ArticleWriterAgent(ollamaClient, jsonRepair);
  const qaAgent = new ArticleQAAgent();
  const seoAgent = new SEOAgent(ollamaClient, jsonRepair);

  return new ArticleCrew(
    topicPlanner,
    articleWriter,
    qaAgent,
    seoAgent,
    strapiClient
  );
};
