import React from 'react';
import { staticFile, Img, useCurrentFrame, useVideoConfig, interpolate } from 'remotion';
import { COLORS } from '../constants/theme';
import { computeSpringProgress } from '../utils/motion';

export const IntroBrandHook: React.FC = () => {
    const frame = useCurrentFrame();
    const { fps } = useVideoConfig();

    // Morph animation starts at frame 26 (0.87s into video)
    // Spring progresses from 0 (centered hero splash) to 1 (top brand bar)
    const morphSpring = computeSpringProgress(frame, fps, 26, 14, 90);

    // Initial state (frame 0-26): Centered hero intro (guaranteed 100% visible at frame 0)
    // Target state (frame 40+): Anchored top brand header
    const containerTop = interpolate(morphSpring, [0, 1], [640, 150]);
    const iconSize = interpolate(morphSpring, [0, 1], [150, 68]);
    const iconRadius = interpolate(morphSpring, [0, 1], [38, 18]);
    const titleSize = interpolate(morphSpring, [0, 1], [54, 34]);
    const subtitleOpacity = interpolate(morphSpring, [0, 0.7], [1, 0], { extrapolateRight: 'clamp' });
    const subtitleHeight = interpolate(morphSpring, [0, 1], [90, 0], { extrapolateRight: 'clamp' });

    return (
        <div
            style={{
                position: 'absolute',
                top: containerTop,
                left: '50%',
                transform: 'translateX(-50%)',
                width: 900,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                zIndex: 60,
                pointerEvents: 'none'
            }}
        >
            {/* Horizontal or Vertical layout depending on morph */}
            <div
                style={{
                    display: 'flex',
                    flexDirection: morphSpring > 0.4 ? 'row' : 'column',
                    alignItems: 'center',
                    gap: morphSpring > 0.4 ? 20 : 24
                }}
            >
                {/* App Logo Squircle */}
                <div
                    style={{
                        width: iconSize,
                        height: iconSize,
                        borderRadius: iconRadius,
                        background: '#18342B',
                        padding: morphSpring > 0.4 ? 4 : 8,
                        boxShadow: '0 20px 60px rgba(0, 0, 0, 0.6), 0 0 40px rgba(187, 213, 131, 0.3)',
                        border: '2px solid rgba(187, 213, 131, 0.5)',
                        overflow: 'hidden',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0
                    }}
                >
                    <Img
                        src={staticFile('app-icon.png')}
                        style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'contain',
                            borderRadius: iconRadius - 4
                        }}
                    />
                </div>

                {/* App Title & Header Badge */}
                <div
                    style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: morphSpring > 0.4 ? 'flex-start' : 'center',
                        textAlign: morphSpring > 0.4 ? 'left' : 'center'
                    }}
                >
                    <div
                        style={{
                            fontSize: titleSize,
                            fontWeight: 900,
                            color: '#FFFFFF',
                            letterSpacing: -1,
                            textShadow: '0 4px 20px rgba(0, 0, 0, 0.5)'
                        }}
                    >
                        Finance Tracker
                    </div>

                    <div
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            marginTop: morphSpring > 0.4 ? 2 : 10
                        }}
                    >
                        <span
                            style={{
                                fontSize: morphSpring > 0.4 ? 14 : 18,
                                fontWeight: 800,
                                color: COLORS.primary,
                                background: 'rgba(187, 213, 131, 0.18)',
                                border: `1.5px solid ${COLORS.primary}`,
                                padding: morphSpring > 0.4 ? '3px 10px' : '6px 18px',
                                borderRadius: 14,
                                textTransform: 'uppercase',
                                letterSpacing: 0.5
                            }}
                        >
                            ● 100% Offline • Philippine Built
                        </span>
                    </div>
                </div>
            </div>

            {/* Subtitle & Trust Badges (Visible during opening hook, then folds) */}
            <div
                style={{
                    opacity: subtitleOpacity,
                    maxHeight: subtitleHeight,
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    marginTop: 18,
                    gap: 12
                }}
            >
                <div
                    style={{
                        fontSize: 22,
                        color: 'rgba(255, 255, 255, 0.85)',
                        fontWeight: 600,
                        textAlign: 'center'
                    }}
                >
                    All Your PH Banks, Wallets & Loans in One Place
                </div>

                <div style={{ display: 'flex', gap: 12 }}>
                    {['🔒 Zero Cloud Sync', '⚡ Encrypted SQLite', '🇵🇭 BDO • GCash • Maya'].map((feat) => (
                        <div
                            key={feat}
                            style={{
                                background: 'rgba(255, 255, 255, 0.08)',
                                border: '1px solid rgba(255, 255, 255, 0.15)',
                                padding: '6px 14px',
                                borderRadius: 12,
                                fontSize: 14,
                                fontWeight: 700,
                                color: '#FFF'
                            }}
                        >
                            {feat}
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
};
