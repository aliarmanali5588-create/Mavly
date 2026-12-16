export type AccountAvatarType = 'default' | 'preset' | 'upload';

export interface AccountProfileData {
  userId: string;
  email: string;
  fullName: string;
  avatarType: AccountAvatarType;
  avatarId: string | null;
  avatarUrl: string | null;
}

export class AccountApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'AccountApiError';
    this.status = status;
    this.code = code;
  }
}

function authHeaders(accessToken: string): Record<string, string> {
  return {
    Accept: 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };
}

async function parseResponse<T>(response: Response): Promise<T> {
  const json = (await response.json().catch(() => null)) as {
    data?: T;
    errors?: { errorCode?: string; errorMessage?: string } | null;
  } | null;

  if (!response.ok || json?.errors) {
    throw new AccountApiError(
      json?.errors?.errorMessage ?? 'Profile request failed.',
      response.status,
      json?.errors?.errorCode ?? 'PROFILE_REQUEST_FAILED'
    );
  }
  return json?.data as T;
}

export async function fetchAccountProfile(
  accessToken: string
): Promise<AccountProfileData> {
  const response = await fetch('/api/account/profile', {
    headers: authHeaders(accessToken),
    cache: 'no-store',
  });
  return parseResponse<AccountProfileData>(response);
}

export async function updateAccountProfile(
  accessToken: string,
  input: {
    fullName?: string;
    avatarType?: 'preset' | 'default';
    avatarId?: string;
  }
): Promise<AccountProfileData> {
  const response = await fetch('/api/account/profile', {
    method: 'PUT',
    headers: {
      ...authHeaders(accessToken),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(input),
  });
  const data = await parseResponse<AccountProfileData>(response);
  window.dispatchEvent(new CustomEvent('mavly:profile-updated', { detail: data }));
  return data;
}

export function uploadAccountAvatar(
  accessToken: string,
  blob: Blob,
  contentType: string,
  onProgress?: (percent: number) => void
): Promise<AccountProfileData> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/account/avatar/upload');
    xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.setRequestHeader('Accept', 'application/json');

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
      }
    };

    xhr.onload = () => {
      try {
        const json = JSON.parse(xhr.responseText || '{}') as {
          data?: AccountProfileData;
          errors?: { errorCode?: string; errorMessage?: string } | null;
        };
        if (xhr.status >= 200 && xhr.status < 300 && !json.errors && json.data) {
          onProgress?.(100);
          window.dispatchEvent(
            new CustomEvent('mavly:profile-updated', { detail: json.data })
          );
          resolve(json.data);
          return;
        }
        reject(
          new AccountApiError(
            json.errors?.errorMessage ?? 'Could not upload profile photo.',
            xhr.status || 500,
            json.errors?.errorCode ?? 'AVATAR_UPLOAD_FAILED'
          )
        );
      } catch {
        reject(
          new AccountApiError(
            'Could not upload profile photo.',
            xhr.status || 500,
            'AVATAR_UPLOAD_FAILED'
          )
        );
      }
    };

    xhr.onerror = () => {
      reject(
        new AccountApiError(
          'Network error while uploading profile photo.',
          0,
          'NETWORK_ERROR'
        )
      );
    };

    xhr.send(blob);
  });
}
