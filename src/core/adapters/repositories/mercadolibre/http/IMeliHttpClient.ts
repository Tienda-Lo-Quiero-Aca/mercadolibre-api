import { AxiosRequestConfig } from 'axios';

export interface MeliRequestConfig extends AxiosRequestConfig {
  appKey?: string;
}

export interface MeliDeleteResponse<T> {
  status: number;
  data: T | null;
}

export type MeliGetResponse<T> = MeliDeleteResponse<T>;
export type MeliPutResponse<T> = MeliDeleteResponse<T>;
export type MeliPostResponse<T> = MeliDeleteResponse<T>;

export interface IMeliHttpClient {
  get<T>(path: string, config?: MeliRequestConfig): Promise<T | null>;
  /**
   * Como get, pero devuelve el status de los 4xx (salvo 429) en lugar de
   * convertirlos en null: permite distinguir "no existe" de "ML no respondió".
   */
  getWithMeta<T>(
    path: string,
    config?: MeliRequestConfig,
  ): Promise<MeliGetResponse<T> | null>;
  post<T>(
    path: string,
    body: unknown,
    config?: MeliRequestConfig,
  ): Promise<T | null>;
  postWithMeta<T>(
    path: string,
    body: unknown,
    config?: MeliRequestConfig,
  ): Promise<MeliPostResponse<T> | null>;
  put<T>(
    path: string,
    body: unknown,
    config?: MeliRequestConfig,
  ): Promise<T | null>;
  putWithMeta<T>(
    path: string,
    body: unknown,
    config?: MeliRequestConfig,
  ): Promise<MeliPutResponse<T> | null>;
  delete<T>(path: string, config?: MeliRequestConfig): Promise<T | null>;
  deleteWithMeta<T>(
    path: string,
    config?: MeliRequestConfig,
  ): Promise<MeliDeleteResponse<T> | null>;
}
