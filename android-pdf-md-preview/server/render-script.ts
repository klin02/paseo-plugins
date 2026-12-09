// Use existing system renderers; no downloaded code, native Node add-on or remote viewer.
export const renderScript = String.raw`
import ctypes as C
import ctypes.util
import math
import re
import resource
import sys
import xml.etree.ElementTree as ET

resource.setrlimit(resource.RLIMIT_AS, (768*1024*1024, 768*1024*1024))
resource.setrlimit(resource.RLIMIT_CPU, (15, 15))
source = open(sys.argv[1], 'rb').read()
requested = int(sys.argv[2])
if sys.argv[3] == 'image':
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = 24_000_000
    import warnings
    warnings.simplefilter('error', Image.DecompressionBombWarning)
    with Image.open(sys.argv[1]) as image:
        if image.format not in ('PNG','JPEG','GIF','WEBP'):
            raise ValueError('Supported images: SVG, PNG, JPEG, GIF and WebP')
        image = ImageOps.exif_transpose(image)
        image.thumbnail((requested,8192), Image.Resampling.LANCZOS)
        image.convert('RGBA').save(sys.stdout.buffer, format='PNG')
    sys.exit(0)

if len(source) > 2*1024*1024:
    raise ValueError('SVG exceeds 2 MiB')
if b'<!ENTITY' in source.upper():
    raise ValueError('SVG entities are disabled')
# Diagram exporters often include the SVG 1.1 public doctype. Drop declarations.
source=re.sub(br'<!DOCTYPE[^>\[]*>',b'',source,flags=re.I)
if b'<!DOCTYPE' in source.upper():
    raise ValueError('SVG internal document types are disabled')
root = ET.fromstring(source)
if root.tag.split('}')[-1].lower() != 'svg':
    raise ValueError('Expected an SVG root')

def check_css(value):
    lower=value.lower()
    if '@import' in lower or chr(92) in value:
        raise ValueError('SVG imports and CSS escapes are disabled')
    for ref in re.findall(r'url\(\s*([^)]*)\)',value,re.I):
        if not ref.strip().strip(chr(34)+chr(39)).startswith('#'):
            raise ValueError('SVG external resources are disabled')

for count,element in enumerate(root.iter()):
    if count > 30000:
        raise ValueError('SVG has too many elements')
    tag=element.tag.split('}')[-1].lower()
    if tag in ('script','foreignobject','image','feimage','animate','animatetransform','set'):
        raise ValueError('SVG scripts, embedded images and animation are disabled')
    if tag=='style':
        check_css(''.join(element.itertext()))
    for key,value in element.attrib.items():
        if key=='{http://www.w3.org/XML/1998/namespace}base':
            raise ValueError('SVG external base URIs are disabled')
        key=key.split('}')[-1].lower()
        if key.startswith('on'):
            raise ValueError('SVG events are disabled')
        if key in ('href','src') and not value.startswith('#'):
            raise ValueError('SVG external references are disabled')
        check_css(value)

# Serialize the checked tree so processing instructions never reach the renderer.
source=ET.tostring(root)
libraries={name:C.util.find_library(name) for name in ('rsvg-2','cairo','gobject-2.0')}
if not all(libraries.values()):
    raise ValueError('SVG preview needs system librsvg, Cairo and GObject libraries')
rsvg=C.CDLL(libraries['rsvg-2']);cairo=C.CDLL(libraries['cairo']);gobject=C.CDLL(libraries['gobject-2.0'])
P=C.c_void_p
rsvg.rsvg_handle_new_from_data.argtypes=[P,C.c_size_t,C.POINTER(P)];rsvg.rsvg_handle_new_from_data.restype=P
rsvg.rsvg_handle_get_intrinsic_size_in_pixels.argtypes=[P,C.POINTER(C.c_double),C.POINTER(C.c_double)];rsvg.rsvg_handle_get_intrinsic_size_in_pixels.restype=C.c_int
rsvg.rsvg_handle_render_document.argtypes=[P,P,P,C.POINTER(P)];rsvg.rsvg_handle_render_document.restype=C.c_int
cairo.cairo_image_surface_create.argtypes=[C.c_int,C.c_int,C.c_int];cairo.cairo_image_surface_create.restype=P
cairo.cairo_create.argtypes=[P];cairo.cairo_create.restype=P
cairo.cairo_paint.argtypes=[P]
cairo.cairo_set_source_rgb.argtypes=[P,C.c_double,C.c_double,C.c_double]
cairo.cairo_surface_write_to_png_stream.argtypes=[P,P,P];cairo.cairo_surface_write_to_png_stream.restype=C.c_int
cairo.cairo_destroy.argtypes=[P];cairo.cairo_surface_destroy.argtypes=[P];gobject.g_object_unref.argtypes=[P]
err=P();handle=rsvg.rsvg_handle_new_from_data(source,len(source),C.byref(err))
if not handle:
    raise ValueError('librsvg rejected this SVG')
w=C.c_double();h=C.c_double()
if not rsvg.rsvg_handle_get_intrinsic_size_in_pixels(handle,C.byref(w),C.byref(h)) or min(w.value,h.value)<=0:
    box=root.get('viewBox','').replace(',',' ').split()
    if len(box)==4:
        w.value=float(box[2]);h.value=float(box[3])
    else:
        w.value=800;h.value=600
if not math.isfinite(w.value+h.value) or min(w.value,h.value)<=0:
    raise ValueError('SVG dimensions are invalid')
scale=min(requested/w.value,8192/max(w.value,h.value),math.sqrt(16*1024*1024/(w.value*h.value)))
width=max(1,round(w.value*scale));height=max(1,round(h.value*scale))
surface=cairo.cairo_image_surface_create(0,width,height);context=cairo.cairo_create(surface)
cairo.cairo_set_source_rgb(context,1,1,1);cairo.cairo_paint(context)
class Rect(C.Structure):
    _fields_=[('x',C.c_double),('y',C.c_double),('width',C.c_double),('height',C.c_double)]
rectangle=Rect(0,0,width,height)
if not rsvg.rsvg_handle_render_document(handle,context,C.byref(rectangle),C.byref(err)):
    raise ValueError('librsvg could not render this SVG')
chunks=[]
@C.CFUNCTYPE(C.c_int,P,P,C.c_uint)
def write(closure,data,length):
    chunks.append(C.string_at(data,length));return 0
if cairo.cairo_surface_write_to_png_stream(surface,write,None):
    raise ValueError('Cairo PNG encoding failed')
sys.stdout.buffer.write(b''.join(chunks))
cairo.cairo_destroy(context);cairo.cairo_surface_destroy(surface);gobject.g_object_unref(handle)
`;
