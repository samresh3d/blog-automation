import axios, { AxiosError, AxiosInstance } from "axios";

export class StrapiClient {
  private readonly client: AxiosInstance;

  constructor() {
    const baseUrl = process.env.STRAPI_BASE_URL;
    const token = process.env.STRAPI_TOKEN;

    if (!baseUrl) {
      throw new Error("STRAPI_BASE_URL is not configured");
    }

    if (!token) {
      throw new Error("STRAPI_TOKEN is not configured");
    }

    this.client = axios.create({
      baseURL: `${baseUrl.replace(/\/$/, "")}/api/pages-articles`,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      timeout: 120_000,
    });
  }

  async createArticle(payload: unknown): Promise<unknown> {
    try {
      const response = await this.client.post("", payload);
      return response.data;
    } catch (error) {
      this.logError("createArticle", error);
      throw new Error("Failed to create Strapi article");
    }
  }

  async getArticle(id: number): Promise<unknown> {
    try {
      const response = await this.client.get(`/${id}`);
      return response.data;
    } catch (error) {
      this.logError("getArticle", error);
      throw new Error(`Failed to fetch Strapi article ${id}`);
    }
  }

  async updateArticle(id: number, payload: unknown): Promise<unknown> {
    try {
      const response = await this.client.put(`/${id}`, payload);
      return response.data;
    } catch (error) {
      this.logError("updateArticle", error);
      throw new Error(`Failed to update Strapi article ${id}`);
    }
  }

  async deleteArticle(id: number): Promise<void> {
    try {
      await this.client.delete(`/${id}`);
    } catch (error) {
      this.logError("deleteArticle", error);
      throw new Error(`Failed to delete Strapi article ${id}`);
    }
  }

  private logError(context: string, error: unknown): void {
    const axiosError = error as AxiosError;
    const status = axiosError.response?.status;
    const statusText = axiosError.response?.statusText;
    const data = axiosError.response?.data;

    console.error(`Strapi ${context} error`, {
      status,
      statusText,
      data,
    });
  }
}
