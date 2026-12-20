#include "pro_registry.h"

#ifndef FOLIO_PRO_ENABLED
namespace folio {
std::unique_ptr<Provider> createCommercialProvider(QObject *) {
    return nullptr;
}
}
#endif
