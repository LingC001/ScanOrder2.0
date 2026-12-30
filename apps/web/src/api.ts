import type {
  AdminCategory,
  ApiErrorCode,
  ApiErrorResponse,
  AuthStatus,
  Category,
  CreateCategoryInput,
  CreateOrderInput,
  Food,
  FoodStatus,
  Order,
  OrderStatus,
  Page,
  UpdateCategoryInput,
  UpdateOrderStatusInput,
} from '@scanorder/contracts';

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code?: ApiErrorCode;
  readonly details?: string[];
  readonly requestId?: string;

  constructor(
    message: string,
    options: {
      statusCode: number;
      code?: ApiErrorCode;
      details?: string[];
      requestId?: string;
    },
  ) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.details = options.details;
    this.requestId = options.requestId;
  }
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === 'string' && item.length > 0);
  return items.length > 0 ? items : undefined;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, options);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new Error('网络连接失败，请稍后重试');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const record = body && typeof body === 'object' ? (body as Partial<ApiErrorResponse>) : {};
    const details = stringArray(record.details);
    const legacyArray = stringArray(record.message);
    const displayMessage = details
      ? details.join('；')
      : typeof record.message === 'string' && record.message.trim().length > 0
        ? record.message
        : legacyArray
          ? legacyArray.join('；')
          : '请求失败，请稍后重试';
    const statusCode = typeof record.statusCode === 'number' ? record.statusCode : response.status;
    const code = typeof record.code === 'string' ? record.code : undefined;
    const requestId =
      typeof record.requestId === 'string' && record.requestId.length > 0
        ? record.requestId
        : (response.headers.get('x-request-id') ?? undefined);
    throw new ApiError(displayMessage, {
      statusCode,
      code,
      details: details ?? legacyArray,
      requestId,
    });
  }
  return body as T;
}

function queryString(values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== undefined && value !== '') params.set(key, String(value));
  const result = params.toString();
  return result ? `?${result}` : '';
}

function jsonRequest<T>(path: string, method: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export const api = {
  merchantAuth: () => request<AuthStatus>('/auth/merchant'),
  customerAuth: () => request<AuthStatus>('/auth/customer'),
  loginMerchant: (username: string, password: string) =>
    jsonRequest<AuthStatus>('/auth/merchant/login', 'POST', { username, password }),
  logoutMerchant: () => request<{ ok: true }>('/auth/merchant/logout', { method: 'POST' }),
  loginCustomer: () => request<AuthStatus>('/auth/customer/login', { method: 'POST' }),
  logoutCustomer: () => request<{ ok: true }>('/auth/customer/logout', { method: 'POST' }),

  foods: (signal?: AbortSignal) => request<Food[]>('/foods', { signal }),
  orders: (signal?: AbortSignal) => request<Order[]>('/customer/orders', { signal }),
  order: (id: string, signal?: AbortSignal) =>
    request<Order>(`/customer/orders/${encodeURIComponent(id)}`, { signal }),
  createOrder: (input: CreateOrderInput) => jsonRequest<Order>('/orders', 'POST', input),

  adminCategories: (signal?: AbortSignal) =>
    request<AdminCategory[]>('/admin/categories', { signal }),
  createCategory: (input: CreateCategoryInput) =>
    jsonRequest<AdminCategory>('/admin/categories', 'POST', input),
  updateCategory: (id: string, input: UpdateCategoryInput) =>
    jsonRequest<AdminCategory>(`/admin/categories/${id}`, 'PATCH', input),
  deleteCategory: (id: string) => request<void>(`/admin/categories/${id}`, { method: 'DELETE' }),

  adminFoods: (
    filters: {
      page?: number;
      pageSize?: number;
      search?: string;
      categoryId?: string;
      status?: FoodStatus;
    },
    signal?: AbortSignal,
  ) => request<Page<Food>>(`/admin/foods${queryString(filters)}`, { signal }),
  adminFood: (id: string, signal?: AbortSignal) => request<Food>(`/admin/foods/${id}`, { signal }),
  createFood: (body: FormData) => request<Food>('/admin/foods', { method: 'POST', body }),
  updateFood: (id: string, body: FormData) =>
    request<Food>(`/admin/foods/${id}`, { method: 'PATCH', body }),
  setFoodStatus: (id: string, status: 'active' | 'inactive') =>
    jsonRequest<Food>(`/admin/foods/${id}/status`, 'PATCH', { status }),
  archiveFood: (id: string) => request<Food>(`/admin/foods/${id}`, { method: 'DELETE' }),
  restoreFood: (id: string) => request<Food>(`/admin/foods/${id}/restore`, { method: 'POST' }),

  adminOrders: (
    filters: { page?: number; pageSize?: number; search?: string; status?: OrderStatus },
    signal?: AbortSignal,
  ) => request<Page<Order>>(`/admin/orders${queryString(filters)}`, { signal }),
  adminOrder: (id: string, signal?: AbortSignal) =>
    request<Order>(`/admin/orders/${id}`, { signal }),
  updateOrderStatus: (id: string, input: UpdateOrderStatusInput) =>
    jsonRequest<Order>(`/admin/orders/${id}/status`, 'PATCH', input),
};

export type { Category };
