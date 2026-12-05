import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import OnboardingWalkthrough, {
  ONBOARDING_DONE_KEY,
  ONBOARDING_STEP_KEY,
  ONBOARDING_STEPS,
  resetOnboarding,
} from '../OnboardingWalkthrough';

describe('OnboardingWalkthrough (item 25)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('shows the first step for a new user and advances', () => {
    render(<OnboardingWalkthrough />);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(`1 of ${ONBOARDING_STEPS.length}`, { exact: false })).toBeInTheDocument();
    fireEvent.click(screen.getByText('Next'));
    expect(screen.getByText(`2 of ${ONBOARDING_STEPS.length}`, { exact: false })).toBeInTheDocument();
    expect(window.localStorage.getItem(ONBOARDING_STEP_KEY)).toBe('1');
  });

  it('resumes from the stored step', () => {
    window.localStorage.setItem(ONBOARDING_STEP_KEY, '2');
    render(<OnboardingWalkthrough />);
    expect(screen.getByText(`3 of ${ONBOARDING_STEPS.length}`, { exact: false })).toBeInTheDocument();
  });

  it('skip marks done and hides; done users never see it', () => {
    const { unmount } = render(<OnboardingWalkthrough />);
    fireEvent.click(screen.getAllByText('Skip tour')[0]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(window.localStorage.getItem(ONBOARDING_DONE_KEY)).toBe('1');
    unmount();
    const { container } = render(<OnboardingWalkthrough />);
    expect(container).toBeEmptyDOMElement();
  });

  it('finishing the last step marks done; reset replays from step 0', () => {
    window.localStorage.setItem(ONBOARDING_STEP_KEY, String(ONBOARDING_STEPS.length - 1));
    const { unmount } = render(<OnboardingWalkthrough />);
    fireEvent.click(screen.getByText('Start streaming'));
    expect(window.localStorage.getItem(ONBOARDING_DONE_KEY)).toBe('1');
    unmount();
    resetOnboarding();
    render(<OnboardingWalkthrough />);
    expect(screen.getByText(`1 of ${ONBOARDING_STEPS.length}`, { exact: false })).toBeInTheDocument();
  });
});
