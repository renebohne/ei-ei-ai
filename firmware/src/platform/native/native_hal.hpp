#pragma once

#include "hal/hal.hpp"

namespace eieiai::platform::native {

/// Native host HAL placeholder for `pio test -e native`.
struct NativeHal : public eieiai::hal::HalPlaceholder {};

}  // namespace eieiai::platform::native
