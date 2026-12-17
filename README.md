# CloudSky

**Real-time 3D volumetric weather for iPhone, iPad, and Web.**

CloudSky pairs a native **Metal** / **WebGL 2** procedural volumetric cloud renderer (ported and extended from [Cloud Lab](https://github.com/lovisdotio/cloud-lab)) with **Met Office UKV 2km** forecasts, **EUMETSAT Meteosat IR** satellite imagery, **60fps optical-flow rainfall radar**, real solar/lunar astronomy, **ERA5 climate normals**, and **UKV vs. ECMWF model confidence**.

## Highlights
- **3D Volumetric Clouds & Rain Curtains**: 8 cloud families, 7 atmospheric lighting rigs, GPU raymarched virga/rain shafts, and glass-rim splash physics.
- **True Astronomy**: Real solar altitude/azimuth and physically shaded 3D lunar phases with earthshine.
- **CloudCast-Inspired Radar**: Native Apple Maps Light/Dark muted vector basemaps, 768×768 native-res radar, 60fps optical-flow `+90m` nowcasting, and live EUMETSAT Meteosat 10.5 µm IR cloud overlay.
- **iOS Native Features**: CoreMotion Gyro "Look Up" mode, procedural AVAudioEngine rain/wind ambience + CoreHaptics raindrop taps, 24-hour "Play Today" sky time-lapse, and shareable sky postcards.
- **Climate & Sky Honesty**: 10-year ERA5 temperature anomaly & month-to-date rainfall vs. average, plus Met Office UKV vs. ECMWF IFS forecast spread.

## Licences & Data Credits
- **Cloud Lab**: MIT License — Copyright (c) 2026 Lovis Odin (`github.com/lovisdotio/cloud-lab`).
- **Met Office Data**: Contains Met Office data © British Crown copyright 2026, licensed under CC BY-SA 4.0.
- **Open-Meteo & ERA5**: Weather data by Open-Meteo.com (CC BY 4.0); contains modified Copernicus Climate Change Service ERA5 data.
- **EUMETSAT**: Contains modified EUMETSAT Meteosat data 2026.
- **RainViewer**: Radar mosaic frames provided by RainViewer.com.
