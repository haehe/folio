#pragma once
#include "capabilities.h"
#include <memory>

class QObject;

namespace folio {
// Returns the compile-time injected commercial provider when built with -DFOLIO_PRO_DIR,
// or nullptr in open-source Community builds.
std::unique_ptr<Provider> createCommercialProvider(QObject *parent);
}
