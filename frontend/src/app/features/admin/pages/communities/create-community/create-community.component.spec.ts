import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {ChangeDetectionStrategy, Component} from '@angular/core';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {provideRouter, Router} from '@angular/router';
import {vi, describe, it, expect, beforeEach} from 'vitest';
import {toast} from 'ngx-sonner';

import {AdminCreateCommunityComponent} from './create-community.component';
import {AdminCreateCommunityComponentHarness} from './create-community.component.harness';
import {CommunitiesService} from '@/core/services/communities.service';

@Component({
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class CommunitiesRouteStubComponent {}

describe('AdminCreateCommunityComponent', () => {
  let fixture: ComponentFixture<AdminCreateCommunityComponent>;
  let component: AdminCreateCommunityComponent;
  let communitiesServiceMock: {
    create: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    communitiesServiceMock = {
      create: vi.fn().mockResolvedValue('org_new'),
    };

    await TestBed.configureTestingModule({
      imports: [AdminCreateCommunityComponent],
      providers: [
        provideRouter([
          {path: 'admin/communities', component: CommunitiesRouteStubComponent},
        ]),
        {provide: CommunitiesService, useValue: communitiesServiceMock},
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AdminCreateCommunityComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('auto-populates slug from name until manually edited, and resumes when cleared', async () => {
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      AdminCreateCommunityComponentHarness,
    );

    expect(component.communityModel().slug).toBe('');
    expect(await harness.isSaveDisabled()).toBe(true);

    await harness.setName('First Name');
    await fixture.whenStable();
    expect(component.communityModel().slug).toBe('first-name');
    expect(await harness.isSaveDisabled()).toBe(false);

    await harness.setName('Second Name');
    await fixture.whenStable();
    expect(component.communityModel().slug).toBe('second-name');

    // Manual edit locks slug against further name changes
    await harness.setSlug('my-custom-slug');
    await fixture.whenStable();
    await harness.setName('Changed Name');
    await fixture.whenStable();
    expect(component.communityModel().slug).toBe('my-custom-slug');
    expect(component.displaySlug()).toBe('my-custom-slug');

    // Clearing slug leaves the box empty so the user can type a custom slug,
    // and resumes auto-generation on the next name edit.
    await harness.setSlug('');
    await fixture.whenStable();
    expect(component.communityModel().slug).toBe('');

    await harness.setName('Resumed Name');
    await fixture.whenStable();
    expect(component.communityModel().slug).toBe('resumed-name');
  });

  it('rejects invalid manual slugs and blocks create', async () => {
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      AdminCreateCommunityComponentHarness,
    );

    await harness.setName('QA Invalid Slug Collective');
    await harness.setSlug('Bad Slug!!');
    await fixture.whenStable();

    expect(await harness.getSlugErrorText()).not.toBeNull();
    expect(await harness.isSaveDisabled()).toBe(true);

    await component.onSubmit();
    expect(communitiesServiceMock.create).not.toHaveBeenCalled();
  });

  it('adds, validates, and updates vetting questions via the shared editor', async () => {
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      AdminCreateCommunityComponentHarness,
    );

    await harness.setName('Test Community');
    await fixture.whenStable();
    expect(await harness.isVettingEmptyVisible()).toBe(true);
    expect(await harness.getVettingQuestionCount()).toBe(0);

    await harness.clickAddQuestion();
    await fixture.whenStable();
    expect(await harness.isVettingEmptyVisible()).toBe(false);
    expect(await harness.getVettingQuestionCount()).toBe(1);
    expect(await harness.getQuestionProblems()).toHaveLength(1);
    expect(await harness.isSaveDisabled()).toBe(true);

    await harness.setQuestionText(0, 'Why do you want to join?');
    await fixture.whenStable();
    expect(await harness.getQuestionProblems()).toEqual([]);
    expect(await harness.isSaveDisabled()).toBe(false);
  });

  it('creates a draft community omitting null optional fields and trims the name', async () => {
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      AdminCreateCommunityComponentHarness,
    );
    const router = TestBed.inject(Router);
    const navigateSpy = vi.spyOn(router, 'navigate');

    await harness.setName('  Fresh Community  ');
    await harness.setSlug('custom');
    await harness.setSlug('');
    await harness.clickPublicDirectoryToggle();
    await fixture.whenStable();
    expect(component.isDirty()).toBe(true);
    expect(await harness.isPublicDirectoryEnabled()).toBe(true);

    await harness.clickSave();
    await fixture.whenStable();

    expect(component.isDirty()).toBe(false);
    expect(communitiesServiceMock.create).toHaveBeenCalledTimes(1);
    const createArgs = communitiesServiceMock.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(createArgs).toMatchObject({
      name: 'Fresh Community',
      slug: 'fresh-community',
      status: 'draft',
      isPublicDirectory: true,
    });
    expect(createArgs['email']).toBeUndefined();
    expect(createArgs['contactInfo']).toBeUndefined();
    expect(createArgs['description']).toBeUndefined();
    expect(navigateSpy).toHaveBeenCalledWith(['/admin/communities']);
  });

  it('blocks create for whitespace-only name and invalid email', async () => {
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      AdminCreateCommunityComponentHarness,
    );

    await harness.setName('   ');
    await fixture.whenStable();
    expect(await harness.isSaveDisabled()).toBe(true);
    await component.onSubmit();
    expect(communitiesServiceMock.create).not.toHaveBeenCalled();

    await harness.setName('Valid Name');
    await harness.setEmail('not-an-email');
    await fixture.whenStable();
    expect(await harness.isSaveDisabled()).toBe(true);
    await component.onSubmit();
    expect(communitiesServiceMock.create).not.toHaveBeenCalled();
  });

  it('shows an error toast when create fails', async () => {
    communitiesServiceMock.create.mockRejectedValueOnce(
      new Error('Slug already taken'),
    );
    const toastSpy = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const harness = await TestbedHarnessEnvironment.harnessForFixture(
      fixture,
      AdminCreateCommunityComponentHarness,
    );

    await harness.setName('Duplicate Org');
    await fixture.whenStable();
    await harness.clickSave();
    await fixture.whenStable();

    expect(toastSpy).toHaveBeenCalledWith('Slug already taken');
    toastSpy.mockRestore();
  });
});
