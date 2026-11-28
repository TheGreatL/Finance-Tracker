import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as Notifications from 'expo-notifications';
import * as ImagePicker from 'expo-image-picker';
import * as IntentLauncher from 'expo-intent-launcher';
import {
    requestInitialAppPermissions,
    requestFileStoragePermission,
    requestBatteryOptimizationExemption,
    BATTERY_OPTIMIZATION_SETTING_KEY,
    resetPermissionRequestLockForTests
} from '../src/services/permissionService';

describe('permissionService', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        resetPermissionRequestLockForTests();
    });

    it('requests notification, media library, and camera permissions on startup', async () => {
        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValueOnce({
            status: 'undetermined' as any,
            expires: 'never',
            granted: false,
            canAskAgain: true
        });
        vi.mocked(Notifications.requestPermissionsAsync).mockResolvedValueOnce({
            status: 'granted' as any,
            expires: 'never',
            granted: true,
            canAskAgain: true
        });

        const result = await requestInitialAppPermissions();

        expect(result).toEqual({
            notifications: true,
            mediaLibrary: true,
            camera: true
        });
        expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
        expect(ImagePicker.requestMediaLibraryPermissionsAsync).toHaveBeenCalledTimes(1);
        expect(ImagePicker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1);
    });

    it('skips requesting media library or camera if already granted', async () => {
        vi.mocked(ImagePicker.getMediaLibraryPermissionsAsync).mockResolvedValueOnce({
            status: 'granted' as any,
            expires: 'never',
            granted: true,
            canAskAgain: true
        });
        vi.mocked(ImagePicker.getCameraPermissionsAsync).mockResolvedValueOnce({
            status: 'granted' as any,
            expires: 'never',
            granted: true,
            canAskAgain: true
        });

        const result = await requestInitialAppPermissions();

        expect(result.mediaLibrary).toBe(true);
        expect(result.camera).toBe(true);
        expect(ImagePicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
        expect(ImagePicker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    });

    it('deduplicates concurrent startup permission calls', async () => {
        const [r1, r2] = await Promise.all([requestInitialAppPermissions(), requestInitialAppPermissions()]);

        expect(r1).toEqual(r2);
        expect(ImagePicker.getMediaLibraryPermissionsAsync).toHaveBeenCalledTimes(1);
    });

    describe('requestFileStoragePermission', () => {
        it('returns true if permission is already granted', async () => {
            vi.mocked(ImagePicker.getMediaLibraryPermissionsAsync).mockResolvedValueOnce({
                status: 'granted' as any,
                expires: 'never',
                granted: true,
                canAskAgain: true
            });

            const granted = await requestFileStoragePermission();
            expect(granted).toBe(true);
            expect(ImagePicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
        });

        it('requests permission if not yet granted and returns true on grant', async () => {
            vi.mocked(ImagePicker.getMediaLibraryPermissionsAsync).mockResolvedValueOnce({
                status: 'undetermined' as any,
                expires: 'never',
                granted: false,
                canAskAgain: true
            });
            vi.mocked(ImagePicker.requestMediaLibraryPermissionsAsync).mockResolvedValueOnce({
                status: 'granted' as any,
                expires: 'never',
                granted: true,
                canAskAgain: true
            });

            const granted = await requestFileStoragePermission();
            expect(granted).toBe(true);
            expect(ImagePicker.requestMediaLibraryPermissionsAsync).toHaveBeenCalledTimes(1);
        });

        it('returns false when user denies file storage permission', async () => {
            vi.mocked(ImagePicker.getMediaLibraryPermissionsAsync).mockResolvedValueOnce({
                status: 'denied' as any,
                expires: 'never',
                granted: false,
                canAskAgain: false
            });
            vi.mocked(ImagePicker.requestMediaLibraryPermissionsAsync).mockResolvedValueOnce({
                status: 'denied' as any,
                expires: 'never',
                granted: false,
                canAskAgain: false
            });

            const granted = await requestFileStoragePermission();
            expect(granted).toBe(false);
        });
    });

    describe('requestBatteryOptimizationExemption', () => {
        it('launches Android REQUEST_IGNORE_BATTERY_OPTIMIZATIONS dialog once on fresh install and persists setting', async () => {
            const executed: { sql: string; params?: any[] }[] = [];
            const mockDb: any = {
                getFirstAsync: vi.fn(async () => null),
                runAsync: vi.fn(async (sql: string, ...params: any[]) => {
                    executed.push({ sql, params });
                    return { changes: 1 };
                })
            };

            const prompted = await requestBatteryOptimizationExemption(mockDb);

            expect(prompted).toBe(true);
            expect(IntentLauncher.startActivityAsync).toHaveBeenCalledWith('android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', {
                data: 'package:com.kenth3great.financetrackermonorepo'
            });
            expect(
                executed.some((e) => e.sql.includes('INSERT OR REPLACE INTO app_settings') && e.params?.includes(BATTERY_OPTIMIZATION_SETTING_KEY))
            ).toBe(true);
        });

        it('skips prompting if battery optimization exemption was already requested previously', async () => {
            const mockDb: any = {
                getFirstAsync: vi.fn(async () => ({ value: '1' })),
                runAsync: vi.fn(async () => ({ changes: 1 }))
            };

            const prompted = await requestBatteryOptimizationExemption(mockDb);

            expect(prompted).toBe(false);
            expect(IntentLauncher.startActivityAsync).not.toHaveBeenCalled();
        });

        it('falls back to IGNORE_BATTERY_OPTIMIZATION_SETTINGS if direct dialog intent fails', async () => {
            vi.mocked(IntentLauncher.startActivityAsync)
                .mockRejectedValueOnce(new Error('ActivityNotFoundException'))
                .mockResolvedValueOnce({ resultCode: -1 } as any);

            const mockDb: any = {
                getFirstAsync: vi.fn(async () => null),
                runAsync: vi.fn(async () => ({ changes: 1 }))
            };

            const prompted = await requestBatteryOptimizationExemption(mockDb);

            expect(prompted).toBe(true);
            expect(IntentLauncher.startActivityAsync).toHaveBeenNthCalledWith(1, 'android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', {
                data: 'package:com.kenth3great.financetrackermonorepo'
            });
            expect(IntentLauncher.startActivityAsync).toHaveBeenNthCalledWith(2, 'android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS');
        });
    });
});
