"""Generate the original pizza illustration used on the entry page."""
import math, random
random.seed(17)
parts=['''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 440">
<defs>
<radialGradient id="crust"><stop stop-color="#fbd885"/><stop offset=".76" stop-color="#e9a94e"/><stop offset=".92" stop-color="#c57830"/><stop offset="1" stop-color="#87421c"/></radialGradient>
<radialGradient id="cheese"><stop stop-color="#f9d875"/><stop offset=".68" stop-color="#edb952"/><stop offset="1" stop-color="#d57c2d"/></radialGradient>
<radialGradient id="pep"><stop stop-color="#d94a2c"/><stop offset=".7" stop-color="#b92920"/><stop offset="1" stop-color="#85231c"/></radialGradient>
<filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".55" numOctaves="3" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter>
<clipPath id="clip"><circle cx="228" cy="218" r="166"/></clipPath>
</defs>
<ellipse cx="231" cy="235" rx="194" ry="183" fill="#743814"/>
<circle cx="228" cy="218" r="190" fill="url(#crust)"/>
<circle cx="228" cy="218" r="172" fill="#b93d20"/>
<circle cx="228" cy="218" r="166" fill="url(#cheese)"/>
''']
for i in range(290):
    a=random.random()*math.tau; r=math.sqrt(random.random())*163
    x=228+math.cos(a)*r;y=218+math.sin(a)*r
    col=random.choice(['#a54a20','#bd6725','#fff0ac','#e29336','#f7cf66'])
    parts.append(f'<ellipse cx="{x:.1f}" cy="{y:.1f}" rx="{random.uniform(1,6):.1f}" ry="{random.uniform(1,3.5):.1f}" fill="{col}" opacity=".65" transform="rotate({random.randrange(180)} {x:.1f} {y:.1f})"/>')
for i in range(100):
    a=random.random()*math.tau;r=random.uniform(175,185)
    x=228+math.cos(a)*r;y=218+math.sin(a)*r
    parts.append(f'<ellipse cx="{x:.1f}" cy="{y:.1f}" rx="{random.uniform(1,5):.1f}" ry="1.8" fill="#87431e" opacity=".5" transform="rotate({math.degrees(a)+90:.0f} {x:.1f} {y:.1f})"/>')
for x,y in [(143,105),(216,91),(295,111),(352,164),(307,207),(242,170),(165,182),(99,208),(139,262),(211,257),(278,284),(328,277),(218,335),(155,320),(365,220)]:
    parts.append(f'<g transform="translate({x} {y}) rotate({random.randrange(360)})"><ellipse rx="21" ry="19" fill="url(#pep)" stroke="#97341c" stroke-width="1.5"/>')
    for j in range(13):
        a=random.random()*math.tau;r=random.random()*15
        parts.append(f'<circle cx="{math.cos(a)*r:.1f}" cy="{math.sin(a)*r:.1f}" r="{random.uniform(.7,2):.1f}" fill="#f18a53" opacity=".8"/>')
    parts.append('</g>')
for i in range(23):
    a=random.random()*math.tau;r=math.sqrt(random.random())*150
    x=228+math.cos(a)*r;y=218+math.sin(a)*r
    parts.append(f'<path d="M0 0 Q-13 -12 0 -23 Q12 -10 0 0Z" fill="#427241" stroke="#31552e" transform="translate({x:.1f} {y:.1f}) rotate({random.randrange(360)})"/>')
parts.append('<circle cx="228" cy="218" r="165" opacity=".13" filter="url(#grain)" style="mix-blend-mode:multiply"/>')
# Delicate slice cuts make the pizza read as a wheel.
for i in range(8):
    a=i*math.tau/8+.18
    x=228+math.cos(a)*188;y=218+math.sin(a)*188
    parts.append(f'<path d="M228 218 L{x:.1f} {y:.1f}" stroke="#8d431e" stroke-width="1.8" opacity=".6"/>')
parts.append('</svg>')
from pathlib import Path
Path('public/pizza.svg').write_text(''.join(parts),encoding='utf-8')
