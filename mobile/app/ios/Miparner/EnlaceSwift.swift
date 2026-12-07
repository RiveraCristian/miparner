// Archivo vacío a propósito: NO BORRAR.
//
// La app está escrita en Objective-C, pero dos pods traen código Swift
// (@react-native-documents/picker y react-native-audio-recorder-player) y se
// enlazan como librerías estáticas. Si el target de la app no tiene ningún
// archivo Swift, Xcode enlaza con clang++ sin las librerías de Swift y el
// archive falla en "Ld" con símbolos de Swift sin resolver. Con un solo
// archivo Swift en el target, Xcode agrega el runtime de Swift al enlazar.
import Foundation
