import {
  HttpBackend,
  HttpEventType,
  HttpXhrBackend,
  provideHttpClient,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import {TestBed} from '@angular/core/testing';
import {MAX_IMAGE_BYTES} from '@shared/images';
import {CONVEX} from 'convex-angular';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {environment} from '../../../../environments/environment';
import {ImageUploadError, ImageUploadService} from './image-upload.service';

const UPLOAD_URL = `${environment.convexSiteUrl}/api/images`;

describe('ImageUploadService', () => {
  let service: ImageUploadService;
  let http: HttpTestingController;
  const file = new File(['image-bytes'], 'poster.png', {type: 'image/png'});

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {provide: HttpXhrBackend, useExisting: HttpBackend},
        {
          provide: CONVEX,
          useValue: {getAuth: () => ({token: 'user-token', decoded: {}})},
        },
      ],
    });
    service = TestBed.inject(ImageUploadService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('sends the file as the signed-in user and reports progress', async () => {
    const onProgress = vi.fn();
    const image = {storageId: 'storage-1', url: 'https://files.example/1'};

    const upload = service.upload(file, {onProgress});
    const request = http.expectOne({method: 'POST', url: UPLOAD_URL});
    request.event({type: HttpEventType.UploadProgress, loaded: 1, total: 4});
    request.flush(image);

    await expect(upload).resolves.toEqual(image);
    expect(request.request.body).toBe(file);
    expect(request.request.headers.get('Authorization')).toBe(
      'Bearer user-token',
    );
    expect(onProgress).toHaveBeenCalledWith(25);
  });

  it("rejects with the server's reason when it refuses the image", async () => {
    const upload = service.upload(file);
    http
      .expectOne(UPLOAD_URL)
      .flush({error: 'Not an image.'}, {status: 415, statusText: ''});

    await expect(upload).rejects.toEqual(new ImageUploadError('Not an image.'));
  });

  it('cancels the request when the signal aborts', async () => {
    const controller = new AbortController();

    const upload = service.upload(file, {signal: controller.signal});
    const request = http.expectOne(UPLOAD_URL);
    controller.abort();

    await expect(upload).rejects.toMatchObject({name: 'AbortError'});
    expect(request.cancelled).toBe(true);
  });

  it('refuses a file over the size limit without sending it', async () => {
    const tooLarge = new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], 'big.png');

    await expect(service.upload(tooLarge)).rejects.toBeInstanceOf(
      ImageUploadError,
    );
  });
});
