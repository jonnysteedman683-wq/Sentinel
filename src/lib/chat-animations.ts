import type { Variants } from 'motion/react';

const EASE_OUT_EXPO: [number, number, number, number] = [0.22, 1, 0.36, 1];

export function createChatFeedContainerVariants(messageCount: number): Variants {
  const staggerChildren =
    messageCount <= 8
      ? 0.055
      : Math.max(0.018, 0.44 / Math.max(messageCount, 1));

  return {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: {
        staggerChildren,
        delayChildren: 0.02,
      },
    },
  };
}

export const chatMessageVariants: Variants = {
  hidden: (role: string = 'ai') => ({
    opacity: 0,
    y: 14,
    x: role === 'user' ? 14 : -14,
    scale: 0.97,
  }),
  visible: {
    opacity: 1,
    y: 0,
    x: 0,
    scale: 1,
    transition: {
      duration: 0.34,
      ease: EASE_OUT_EXPO,
      staggerChildren: 0.06,
      delayChildren: 0.03,
    },
  },
  exit: (role: string = 'ai') => ({
    opacity: 0,
    y: -8,
    x: role === 'user' ? 10 : -10,
    scale: 0.96,
    transition: {
      duration: 0.2,
      ease: 'easeIn',
    },
  }),
};

export const chatMessageChildVariants: Variants = {
  hidden: {
    opacity: 0,
    y: 8,
    scale: 0.985,
  },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      duration: 0.28,
      ease: EASE_OUT_EXPO,
    },
  },
};

export const chatReasoningVariants: Variants = {
  hidden: { opacity: 0, y: 10, x: -10, scale: 0.97 },
  visible: {
    opacity: 1,
    y: 0,
    x: 0,
    scale: 1,
    transition: {
      duration: 0.28,
      ease: EASE_OUT_EXPO,
    },
  },
  exit: {
    opacity: 0,
    y: -6,
    scale: 0.97,
    transition: {
      duration: 0.18,
      ease: 'easeIn',
    },
  },
};
